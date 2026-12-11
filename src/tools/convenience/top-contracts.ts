import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { getBlockHead, resolveDataset } from '../../cache/datasets.js'
import { createQueryCache, stableCacheKey } from '../../cache/query-cache.js'
import { PORTAL_URL } from '../../constants/index.js'
import { detectChainType } from '../../helpers/chain.js'
import { buildTableDescriptor } from '../../helpers/chart-metadata.js'
import { ActionableError, createUnsupportedChainError } from '../../helpers/errors.js'
import { getRecordBlockNumber, portalFetchStreamRangeVisit } from '../../helpers/fetch.js'
import { formatResult, humanizeLabel } from '../../helpers/format.js'
import { registerPortalTool } from '../../helpers/mcp-registration.js'
import {
  buildPaginationInfo,
  decodeOffsetPageCursor,
  encodeOffsetPageCursor,
  paginateOffsetItems,
} from '../../helpers/pagination.js'
import { buildAnalysisCoverage, buildQueryFreshness, buildRankedOrdering } from '../../helpers/result-metadata.js'
import { StreamRecoveryBudget, getStreamRangeRecovery } from '../../helpers/stream-progress.js'
import {
  type ResolvedBlockWindow,
  type TimestampInput,
  describeTimeWindowInput,
  getTimestampWindowNotices,
  resolveTimeframeOrBlocks,
} from '../../helpers/timeframe.js'
import { buildExecutionMetadata, buildToolDescription } from '../../helpers/tool-ux.js'
import { buildMetricCard, buildPortalUi, buildRankedBarsPanel, buildTablePanel } from '../../helpers/ui-metadata.js'

type TopContractsCursorRequest = {
  num_blocks?: number
  timeframe?: string
  from_timestamp?: TimestampInput
  to_timestamp?: TimestampInput
  limit: number
  include_details: boolean
  mode: 'fast' | 'deep'
  window_from_block: number
  window_to_block: number
  range_label: string
  from_lookup?: ResolvedBlockWindow['from_lookup']
  to_lookup?: ResolvedBlockWindow['to_lookup']
  estimated_timeframe?: ResolvedBlockWindow['estimated_timeframe']
}

const INITIAL_EVM_ANALYTICS_CHUNK_SIZE = 500
const MIN_EVM_ANALYTICS_CHUNK_SIZE = 50
const FAST_EVM_ANALYTICS_BLOCK_CAP = 1500
const EVM_ANALYTICS_CACHE_TTL_MS = 30_000
const EVM_ANALYTICS_CACHE_MAX_ENTRIES = 12

const evmAnalyticsCache = createQueryCache<{
  sortedContracts: Array<{
    rank: number
    address: string
    transaction_count: number
    percentage: string
    sample_transactions?: string[]
  }>
  totalTxs: number
  failedTxs: number
  uniqueContracts: number
  autoChunked: boolean
  analyzedFromBlock: number
  analyzedToBlock: number
}>({
  ttl: EVM_ANALYTICS_CACHE_TTL_MS,
  maxEntries: EVM_ANALYTICS_CACHE_MAX_ENTRIES,
})

// ============================================================================
// Tool: Get Top Contracts
// ============================================================================

/**
 * Find the most active contracts on a chain by transaction volume.
 * Perfect for "which contracts are trending?" questions.
 */
export function registerGetTopContractsTool(server: McpServer) {
  registerPortalTool(
    server,
    'portal_evm_get_analytics',
    buildToolDescription('portal_evm_get_analytics'),
    {
      network: z
        .string()
        .optional()
        .describe(
          "Network name (supports short names: 'ethereum', 'polygon', 'base', etc.). Optional when continuing with cursor.",
        ),
      num_blocks: z
        .number()
        .max(10000)
        .optional()
        .default(50)
        .describe('Number of recent blocks to analyze when timeframe is omitted (default: 50, max: 10000)'),
      timeframe: z.string().optional().describe("Optional natural time window like '1h' or '24h'"),
      from_timestamp: z
        .union([z.number(), z.string()])
        .optional()
        .describe(
          'Starting timestamp. Accepts Unix seconds, Unix milliseconds, ISO datetime, or relative input like "1h ago".',
        ),
      to_timestamp: z
        .union([z.number(), z.string()])
        .optional()
        .describe(
          'Ending timestamp. Accepts Unix seconds, Unix milliseconds, ISO datetime, or relative input like "now".',
        ),
      limit: z
        .number()
        .max(100)
        .optional()
        .default(10)
        .describe('Number of top contracts to return (default: 10, max: 100)'),
      include_details: z
        .boolean()
        .optional()
        .default(false)
        .describe('Include sample transaction hashes for each contract'),
      mode: z
        .enum(['fast', 'deep'])
        .optional()
        .default('deep')
        .describe(
          'Execution depth. Defaults to complete requested-window analysis; the optional fast value is only for explicitly bounded previews.',
        ),
      cursor: z.string().optional().describe('Continuation cursor from a previous response'),
    },
    async ({ network, num_blocks, timeframe, from_timestamp, to_timestamp, limit, include_details, mode, cursor }) => {
      const queryStartTime = Date.now()
      const paginationCursor = cursor
        ? decodeOffsetPageCursor<TopContractsCursorRequest>(cursor, 'portal_evm_get_analytics')
        : undefined
      const requestedDataset = network ? await resolveDataset(network) : undefined
      let dataset = paginationCursor?.dataset ?? requestedDataset
      if (!dataset) {
        throw new ActionableError('network is required unless you are continuing with cursor.', [
          'Provide network for a fresh EVM analytics query.',
          'Reuse _pagination.next_cursor from a previous response to continue paging.',
        ])
      }
      const chainType = detectChainType(dataset)
      const networkLabel = humanizeLabel(dataset) ?? dataset

      if (chainType !== 'evm') {
        throw createUnsupportedChainError({
          toolName: 'portal_evm_get_analytics',
          dataset,
          actualChainType: chainType,
          supportedChains: ['evm'],
          suggestions: [
            'Use portal_get_time_series for cross-chain activity over time.',
            'Use portal_get_recent_activity for wallet-style previews on Solana, Bitcoin, or Hyperliquid.',
          ],
        })
      }

      const head = await getBlockHead(dataset)
      if (paginationCursor && requestedDataset && paginationCursor.dataset !== requestedDataset) {
        throw new ActionableError(
          'This cursor belongs to a different network.',
          [
            'Reuse the cursor with the same network as the previous response.',
            'Omit cursor to start a fresh EVM analytics query.',
          ],
          {
            cursor_dataset: paginationCursor.dataset,
            requested_dataset: requestedDataset,
          },
        )
      }

      const resolvedWindow: ResolvedBlockWindow = paginationCursor
        ? {
            from_block: paginationCursor.request.window_from_block,
            to_block: paginationCursor.request.window_to_block,
            range_kind:
              paginationCursor.request.from_timestamp !== undefined ||
              paginationCursor.request.to_timestamp !== undefined
                ? 'timestamp_range'
                : paginationCursor.request.timeframe
                  ? 'timeframe'
                  : 'block_range',
            ...(paginationCursor.request.from_lookup ? { from_lookup: paginationCursor.request.from_lookup } : {}),
            ...(paginationCursor.request.to_lookup ? { to_lookup: paginationCursor.request.to_lookup } : {}),
            ...(paginationCursor.request.estimated_timeframe
              ? { estimated_timeframe: paginationCursor.request.estimated_timeframe }
              : {}),
          }
        : from_timestamp !== undefined || to_timestamp !== undefined || timeframe
          ? await resolveTimeframeOrBlocks({
              dataset,
              timeframe,
              from_timestamp,
              to_timestamp,
            })
          : {
              from_block: Math.max(0, head.number - num_blocks + 1),
              to_block: head.number,
              range_kind: 'block_range' as const,
            }

      const rangeLabel =
        paginationCursor?.request.range_label ??
        (resolvedWindow.range_kind === 'timestamp_range'
          ? `${resolvedWindow.from_lookup?.normalized_input ?? 'window start'} -> ${resolvedWindow.to_lookup?.normalized_input ?? 'window end'}`
          : (timeframe ?? `${num_blocks} blocks`))

      const request: TopContractsCursorRequest = paginationCursor?.request ?? {
        num_blocks,
        ...(timeframe ? { timeframe } : {}),
        ...(from_timestamp !== undefined ? { from_timestamp } : {}),
        ...(to_timestamp !== undefined ? { to_timestamp } : {}),
        limit,
        include_details,
        mode,
        window_from_block: resolvedWindow.from_block,
        window_to_block: resolvedWindow.to_block,
        range_label: rangeLabel,
        ...(resolvedWindow.from_lookup ? { from_lookup: resolvedWindow.from_lookup } : {}),
        ...(resolvedWindow.to_lookup ? { to_lookup: resolvedWindow.to_lookup } : {}),
        ...(resolvedWindow.estimated_timeframe ? { estimated_timeframe: resolvedWindow.estimated_timeframe } : {}),
      }
      const effectiveIncludeDetails = request.include_details

      const effectiveMode = request.mode ?? mode
      const requestedFromBlock = request.window_from_block
      const latestBlock = request.window_to_block
      const pageSize = request.limit
      const currentOffset = paginationCursor?.offset ?? 0
      const windowDescription =
        request.range_label.includes('->') || request.range_label.endsWith('blocks')
          ? request.range_label
          : describeTimeWindowInput(request.range_label)

      let analyzedFromBlock = requestedFromBlock
      const requestedWindowSize = latestBlock - requestedFromBlock + 1
      if (effectiveMode === 'fast' && requestedWindowSize > FAST_EVM_ANALYTICS_BLOCK_CAP) {
        analyzedFromBlock = Math.max(0, latestBlock - FAST_EVM_ANALYTICS_BLOCK_CAP + 1)
      }

      const query = {
        type: 'evm',
        fromBlock: analyzedFromBlock,
        toBlock: latestBlock,
        fields: {
          block: { number: true },
          transaction: {
            to: true,
            hash: true,
            status: true,
          },
        },
        transactions: [{}], // Get all transactions
      }

      // Count transactions per recipient. Large EVM windows can exceed Portal's response-size cap,
      // so we automatically scan them in smaller block chunks instead of failing the whole request.
      const cacheKey = stableCacheKey('evm-analytics', {
        dataset,
        from_block: analyzedFromBlock,
        to_block: latestBlock,
        include_details: effectiveIncludeDetails,
      })
      const { value: cachedScan } = await evmAnalyticsCache.getOrLoad(cacheKey, async () => {
        const contractCounts: Map<string, { count: number; samples: string[] }> = new Map()
        let totalTxs = 0
        let failedTxs = 0
        let currentFrom = analyzedFromBlock
        let chunkSize = Math.min(INITIAL_EVM_ANALYTICS_CHUNK_SIZE, Math.max(1, latestBlock - analyzedFromBlock + 1))
        let autoChunked = false
        const recoveryBudget = new StreamRecoveryBudget()

        while (currentFrom <= latestBlock) {
          const plannedTo = Math.min(currentFrom + chunkSize - 1, latestBlock)
          let lastProcessedBlock: number | undefined
          const chunkCounts: Map<string, { count: number; samples: string[] }> = new Map()
          let chunkTotalTxs = 0
          let chunkFailedTxs = 0

          try {
            const processed = await portalFetchStreamRangeVisit(
              `${PORTAL_URL}/datasets/${dataset}/stream`,
              {
                ...query,
                fromBlock: currentFrom,
                toBlock: plannedTo,
              },
              {
                onRecord: (record) => {
                  const transactions =
                    (
                      record as {
                        transactions?: Array<{ to?: string; hash?: string; status?: number }>
                      }
                    ).transactions || []

                  lastProcessedBlock = getRecordBlockNumber(record) ?? lastProcessedBlock

                  transactions.forEach((tx) => {
                    chunkTotalTxs++
                    if (tx.status === 0) {
                      chunkFailedTxs++
                      return
                    }
                    if (!tx.to) {
                      return
                    }

                    const address = tx.to.toLowerCase()

                    if (!chunkCounts.has(address)) {
                      chunkCounts.set(address, { count: 0, samples: [] })
                    }

                    const entry = chunkCounts.get(address)!
                    entry.count++

                    if (effectiveIncludeDetails && tx.hash && entry.samples.length < 5) {
                      entry.samples.push(tx.hash)
                    }
                  })
                },
              },
            )

            if (processed === 0 || lastProcessedBlock === undefined || lastProcessedBlock < currentFrom) {
              currentFrom = plannedTo + 1
              continue
            }

            totalTxs += chunkTotalTxs
            failedTxs += chunkFailedTxs
            chunkCounts.forEach((chunkEntry, address) => {
              const merged = contractCounts.get(address) ?? { count: 0, samples: [] }
              merged.count += chunkEntry.count

              if (effectiveIncludeDetails && chunkEntry.samples.length > 0 && merged.samples.length < 5) {
                merged.samples.push(...chunkEntry.samples.slice(0, 5 - merged.samples.length))
              }

              contractCounts.set(address, merged)
            })

            currentFrom = Math.max(lastProcessedBlock, plannedTo) + 1
          } catch (error) {
            // This attempt's counters are local and have not been merged.
            const recovery = getStreamRangeRecovery(error, currentFrom, plannedTo, {
              budget: recoveryBudget,
              discardDelivered: true,
              allowTimeout: true,
            })
            if (recovery && chunkSize > MIN_EVM_ANALYTICS_CHUNK_SIZE) {
              chunkSize = Math.max(MIN_EVM_ANALYTICS_CHUNK_SIZE, Math.floor(chunkSize / 2))
              autoChunked = true
              continue
            }

            throw error
          }
        }

        const successfulTxs = Math.max(0, totalTxs - failedTxs)
        const sortedContracts = Array.from(contractCounts.entries())
          .map(([address, data]) => {
            return {
              address,
              transaction_count: data.count,
              percentage: successfulTxs > 0 ? ((data.count / successfulTxs) * 100).toFixed(2) : '0.00',
              sample_transactions: effectiveIncludeDetails ? data.samples : undefined,
            }
          })
          .sort(
            (a, b) =>
              b.transaction_count - a.transaction_count || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0),
          )
          .map((contract, index) => ({
            rank: index + 1,
            ...contract,
          }))

        return {
          sortedContracts,
          totalTxs,
          failedTxs,
          uniqueContracts: contractCounts.size,
          autoChunked,
          analyzedFromBlock,
          analyzedToBlock: latestBlock,
        }
      })

      const sortedContracts = cachedScan.sortedContracts
      const { pageItems, hasMore, nextOffset } = paginateOffsetItems(sortedContracts, pageSize, currentOffset)
      const nextCursor = hasMore
        ? encodeOffsetPageCursor<TopContractsCursorRequest>({
            tool: 'portal_evm_get_analytics',
            dataset,
            request,
            offset: nextOffset ?? currentOffset + pageItems.length,
          })
        : undefined

      const successfulTxs = Math.max(0, cachedScan.totalTxs - cachedScan.failedTxs)
      const summary = {
        network: dataset,
        total_transactions: cachedScan.totalTxs,
        successful_transactions: successfulTxs,
        failed_transactions: cachedScan.failedTxs,
        unique_contracts: cachedScan.uniqueContracts,
        blocks_analyzed: cachedScan.analyzedToBlock - cachedScan.analyzedFromBlock + 1,
        from_block: cachedScan.analyzedFromBlock,
        to_block: latestBlock,
        window: windowDescription,
        page_offset: currentOffset,
        page_returned: pageItems.length,
        top_contract: sortedContracts[0]?.address,
        top_contract_txs: sortedContracts[0]?.transaction_count,
        ...(cachedScan.analyzedFromBlock !== requestedFromBlock ? { requested_from_block: requestedFromBlock } : {}),
      }

      const notices = getTimestampWindowNotices(resolvedWindow)
      notices.push(
        'Recipient rankings count direct top-level transactions (tx.to), which may include EOAs and exclude internal contract calls and reverted transactions (status=0).',
      )
      if (cachedScan.failedTxs > 0) {
        notices.push(
          `Excluded ${cachedScan.failedTxs.toLocaleString()} reverted transactions (status=0) from recipient rankings (counted in total_transactions and failed_transactions).`,
        )
      }
      if (cachedScan.autoChunked) {
        notices.push(
          'Large activity windows were automatically scanned in smaller block chunks to stay within Portal response limits.',
        )
      }
      if (cachedScan.analyzedFromBlock !== requestedFromBlock) {
        notices.push(
          `Analyzed the most recent ${FAST_EVM_ANALYTICS_BLOCK_CAP.toLocaleString()} blocks in the requested window because the caller requested a bounded preview.`,
        )
      }
      if (hasMore) {
        notices.push(
          `Showing ranked contracts ${currentOffset + 1}-${currentOffset + pageItems.length}. Call the same tool again with _pagination.next_cursor to load more.`,
        )
      }

      return formatResult(
        {
          overview: {
            network: dataset,
            total_transactions: cachedScan.totalTxs,
            successful_transactions: successfulTxs,
            failed_transactions: cachedScan.failedTxs,
            unique_contracts: cachedScan.uniqueContracts,
            blocks_analyzed: cachedScan.analyzedToBlock - cachedScan.analyzedFromBlock + 1,
            from_block: cachedScan.analyzedFromBlock,
            to_block: latestBlock,
            window: windowDescription,
            ...(cachedScan.analyzedFromBlock !== requestedFromBlock
              ? { requested_from_block: requestedFromBlock }
              : {}),
          },
          summary,
          tables: [
            buildTableDescriptor({
              id: 'top_contracts',
              dataKey: 'top_contracts',
              rowCount: pageItems.length,
              title: 'Top contracts',
              subtitle: 'Ranked by transaction count across the selected analysis window',
              keyField: 'address',
              defaultSort: { key: 'rank', direction: 'asc' },
              dense: true,
              columns: [
                { key: 'rank', label: 'Rank', kind: 'rank', format: 'integer', align: 'right' },
                { key: 'address', label: 'Contract', kind: 'dimension', format: 'address' },
                { key: 'transaction_count', label: 'Transactions', kind: 'metric', format: 'integer', align: 'right' },
                { key: 'percentage', label: 'Share', kind: 'metric', format: 'percent', unit: '%', align: 'right' },
              ],
            }),
          ],
          top_contracts: pageItems,
        },
        sortedContracts[0]
          ? `Analyzed ${cachedScan.totalTxs.toLocaleString()} EVM transactions on ${networkLabel} across ${windowDescription}. Top recipient: ${sortedContracts[0].address} (${sortedContracts[0].transaction_count} txs, ${sortedContracts[0].percentage}%)`
          : `Analyzed ${cachedScan.totalTxs.toLocaleString()} EVM transactions on ${networkLabel} across ${windowDescription}. No direct transaction recipients found.`,
        {
          toolName: 'portal_evm_get_analytics',
          ...(notices.length > 0 ? { notices } : {}),
          pagination: buildPaginationInfo(pageSize, pageItems.length, nextCursor),
          ordering: buildRankedOrdering({
            sortedBy: 'transaction_count',
            direction: 'desc',
            rankField: 'rank',
          }),
          freshness: buildQueryFreshness({
            finality: 'latest',
            headBlockNumber: head.number,
            windowToBlock: latestBlock,
            resolvedWindow,
          }),
          coverage: buildAnalysisCoverage({
            windowFromBlock: requestedFromBlock,
            windowToBlock: latestBlock,
            analyzedFromBlock: cachedScan.analyzedFromBlock,
            analyzedToBlock: cachedScan.analyzedToBlock,
            hasMore,
          }),
          execution: buildExecutionMetadata({
            limit: pageSize,
            from_block: cachedScan.analyzedFromBlock,
            to_block: latestBlock,
            range_kind: resolvedWindow.range_kind,
            notes: [
              effectiveIncludeDetails
                ? 'Sample transaction hashes were included for ranked recipients.'
                : 'Compact ranked-recipient view.',
            ],
          }),
          ui: buildPortalUi({
            version: 'portal_ui_v1',
            layout: 'dashboard',
            density: 'compact',
            design_intent: 'analytics_dashboard',
            headline: {
              title: `Top contracts on ${networkLabel}`,
              subtitle: windowDescription,
            },
            metric_cards: [
              buildMetricCard({
                id: 'total-transactions',
                label: 'Transactions',
                value_path: 'summary.total_transactions',
                format: 'integer',
                emphasis: 'primary',
              }),
              buildMetricCard({
                id: 'unique-contracts',
                label: 'Unique contracts',
                value_path: 'summary.unique_contracts',
                format: 'integer',
              }),
              buildMetricCard({
                id: 'top-contract-txs',
                label: 'Top contract txs',
                value_path: 'summary.top_contract_txs',
                format: 'integer',
              }),
            ],
            panels: [
              buildRankedBarsPanel({
                id: 'contract-bars',
                kind: 'ranked_bars_panel',
                title: 'Top contracts',
                subtitle: 'Horizontal ranking by transaction count.',
                data_key: 'top_contracts',
                category_key: 'address',
                value_key: 'transaction_count',
                rank_key: 'rank',
                value_format: 'integer',
                emphasis: 'primary',
              }),
              buildTablePanel({
                id: 'contract-table',
                kind: 'table_panel',
                title: 'Top contracts table',
                subtitle: 'Ranked contract rows with count and share.',
                table_id: 'top_contracts',
              }),
            ],
            follow_up_actions: [
              ...(nextCursor
                ? [
                    {
                      label: 'Load more ranked contracts',
                      intent: 'continue' as const,
                      target: '_pagination.next_cursor',
                    },
                  ]
                : []),
              { label: 'Show raw ranked rows', intent: 'show_raw', target: 'top_contracts' },
            ],
          }),
          llm: {
            answer_sequence: [
              'overview',
              'summary.total_transactions',
              'summary.unique_contracts',
              'summary.top_contract',
              'summary.top_contract_txs',
              'top_contracts',
            ],
            parser_notes: [
              'overview is the network and window context; top_contracts is the ranked result set for the actual leaders.',
              'top_contracts is sorted by transaction_count descending, so rank 1 is the most active contract in the selected window.',
            ],
          },
          metadata: {
            network: dataset,
            dataset,
            from_block: cachedScan.analyzedFromBlock,
            to_block: latestBlock,
            query_start_time: queryStartTime,
          },
        },
      )
    },
  )
}
