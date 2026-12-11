import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { getBlockHead, resolveDataset } from '../../cache/datasets.js'
import { EVENT_NAMES, PORTAL_URL } from '../../constants/index.js'
import { detectChainType } from '../../helpers/chain.js'
import { createUnsupportedChainError } from '../../helpers/errors.js'
import { portalFetchStreamRangeVisit } from '../../helpers/fetch.js'
import { TRANSACTION_FIELD_PRESETS } from '../../helpers/field-presets.js'
import { buildEvmLogFields } from '../../helpers/fields.js'
import { formatResult } from '../../helpers/format.js'
import { hashString53 } from '../../helpers/hash.js'
import { registerPortalTool } from '../../helpers/mcp-registration.js'
import { buildAnalysisCoverage, buildQueryFreshness } from '../../helpers/result-metadata.js'
import {
  type ResolvedBlockWindow,
  type TimestampInput,
  getTimestampWindowNotices,
  resolveTimeframeOrBlocks,
} from '../../helpers/timeframe.js'
import { buildExecutionMetadata, buildToolDescription } from '../../helpers/tool-ux.js'
import { normalizeEvmAddress } from '../../helpers/validation.js'

// ============================================================================
// Tool: Get Contract Activity Summary (Convenience Wrapper)
// ============================================================================

/**
 * Analyzes contract activity in one call.
 * Returns:
 * - Total interactions
 * - Unique callers
 * - Event emissions
 * - Top callers by frequency
 */
export function registerGetContractActivityTool(server: McpServer) {
  const FAST_MODE_BLOCK_CAP = 3000

  registerPortalTool(
    server,
    'portal_evm_get_contract_activity',
    buildToolDescription('portal_evm_get_contract_activity'),
    {
      network: z.string().describe('Network name or alias'),
      contract_address: z.string().describe('Contract address to analyze'),
      timeframe: z
        .string()
        .optional()
        .default('1000')
        .describe("Analysis period as timeframe or block count. Examples: '1h', '24h', '7d', '3d', '1000'."),
      from_timestamp: z
        .union([z.string(), z.number()])
        .optional()
        .describe(
          'Starting timestamp. Accepts Unix seconds, Unix milliseconds, ISO datetime, or relative input like "1h ago".',
        ),
      to_timestamp: z
        .union([z.string(), z.number()])
        .optional()
        .describe(
          'Ending timestamp. Accepts Unix seconds, Unix milliseconds, ISO datetime, or relative input like "now".',
        ),
      include_events: z.boolean().optional().default(true).describe('Include event log summary'),
      mode: z
        .enum(['fast', 'deep'])
        .optional()
        .default('deep')
        .describe(
          'Execution depth. Defaults to complete requested-window analysis; the optional fast value is only for explicitly bounded previews.',
        ),
    },
    async ({ network, contract_address, timeframe, from_timestamp, to_timestamp, include_events, mode }) => {
      const queryStartTime = Date.now()
      let dataset = await resolveDataset(network)
      const chainType = detectChainType(dataset)

      if (chainType !== 'evm') {
        throw createUnsupportedChainError({
          toolName: 'portal_evm_get_contract_activity',
          dataset,
          actualChainType: chainType,
          supportedChains: ['evm'],
          suggestions: [
            'Use portal_get_recent_activity for a quick wallet-style activity preview.',
            'Use chain-specific Solana or Bitcoin analytics tools for non-EVM datasets.',
          ],
        })
      }

      const normalizedContract = normalizeEvmAddress(contract_address)

      // Resolve block range — numeric values are exact block counts,
      // time-based values (1h, 24h, etc.) use Portal's /timestamps/ API
      let fromBlock: number
      let toBlock: number
      const isBlockCount = /^\d+$/.test(timeframe)
      let resolvedWindow: ResolvedBlockWindow
      const head = await getBlockHead(dataset)
      let windowDescription = timeframe

      if (isBlockCount && from_timestamp === undefined && to_timestamp === undefined) {
        const blockRange = Math.max(1, parseInt(timeframe, 10))
        toBlock = head.number
        fromBlock = Math.max(0, toBlock - blockRange + 1)
        resolvedWindow = {
          from_block: fromBlock,
          to_block: toBlock,
          range_kind: 'block_range',
        }
      } else {
        const resolved = await resolveTimeframeOrBlocks({
          dataset,
          ...(from_timestamp !== undefined || to_timestamp !== undefined
            ? {
                from_timestamp: from_timestamp as TimestampInput | undefined,
                to_timestamp: to_timestamp as TimestampInput | undefined,
              }
            : { timeframe }),
        })
        fromBlock = resolved.from_block
        toBlock = resolved.to_block
        resolvedWindow = resolved
        if (from_timestamp !== undefined || to_timestamp !== undefined) {
          const fromLabel =
            resolved.from_lookup?.normalized_input ?? (from_timestamp !== undefined ? String(from_timestamp) : 'start')
          const toLabel =
            resolved.to_lookup?.normalized_input ?? (to_timestamp !== undefined ? String(to_timestamp) : 'now')
          windowDescription = `${fromLabel} -> ${toLabel}`
        }
      }

      const notices: string[] = getTimestampWindowNotices(resolvedWindow)
      const requestedFromBlock = fromBlock
      const requestedToBlock = toBlock
      if (mode === 'fast') {
        const requestedRange = toBlock - fromBlock + 1
        if (requestedRange > FAST_MODE_BLOCK_CAP) {
          fromBlock = Math.max(fromBlock, toBlock - FAST_MODE_BLOCK_CAP + 1)
          notices.push(
            `Analyzed only blocks ${fromBlock}-${toBlock} of the requested ${requestedFromBlock}-${requestedToBlock} window because the caller requested a bounded preview.`,
          )
        }
      }
      const analyzedFromBlock = fromBlock
      const analyzedToBlock = toBlock
      const windowComplete = analyzedFromBlock <= requestedFromBlock && analyzedToBlock >= requestedToBlock

      const NEUTRAL_EVENT_LABELS: Record<string, string> = {
        '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822': 'Swap (v2-style)',
        '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67': 'Swap (v3-style)',
        '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f': 'Swap (v4-style)',
        '0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438': 'Initialize (v4-style)',
        '0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e06c903a9fbacc1': 'Sync',
        '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c': 'Deposit',
        '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65': 'Withdrawal',
      }

      // Query 1: Transactions to contract (standard preset — no input hex bloat)
      const txQuery = {
        type: 'evm',
        fromBlock: analyzedFromBlock,
        toBlock: analyzedToBlock,
        fields: {
          block: { number: true, timestamp: true },
          transaction: { ...TRANSACTION_FIELD_PRESETS.standard.transaction, status: true },
        },
        transactions: [{ to: [normalizedContract] }],
      }

      // Contract activity aggregates all data, allow higher byte cap for dense chains
      const callerCounts = new Map<string, number>()
      let totalTransactions = 0
      let failedTransactionsExcluded = 0
      await portalFetchStreamRangeVisit(`${PORTAL_URL}/datasets/${dataset}/stream`, txQuery, {
        maxBytes: 100 * 1024 * 1024,
        onRecord: (record) => {
          const transactions =
            (record as { transactions?: Array<{ from?: string; status?: number }> }).transactions || []

          transactions.forEach((tx) => {
            if (tx.status === 0) {
              failedTransactionsExcluded += 1
              return
            }
            totalTransactions += 1
            if (!tx.from) return
            const from = tx.from.toLowerCase()
            callerCounts.set(from, (callerCounts.get(from) || 0) + 1)
          })
        },
      })

      const topCallers = Array.from(callerCounts.entries())
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .slice(0, 10)
        .map(([address, count]) => ({ address, interaction_count: count }))

      // Query 2: Events emitted (if requested)
      let eventsByType: Record<string, number> = {}
      let totalEvents = 0
      if (include_events) {
        const eventsQuery = {
          type: 'evm',
          fromBlock: analyzedFromBlock,
          toBlock: analyzedToBlock,
          fields: {
            block: { number: true, timestamp: true },
            log: buildEvmLogFields(),
          },
          logs: [{ address: [normalizedContract] }],
        }

        await portalFetchStreamRangeVisit(`${PORTAL_URL}/datasets/${dataset}/stream`, eventsQuery, {
          maxBytes: 100 * 1024 * 1024,
          onRecord: (record) => {
            const events = (record as { logs?: Array<{ topics?: string[] }> }).logs || []
            totalEvents += events.length

            events.forEach((event) => {
              const topic0 = event.topics?.[0] || 'unknown'
              const eventName = NEUTRAL_EVENT_LABELS[topic0.toLowerCase()] || EVENT_NAMES[topic0] || topic0
              eventsByType[eventName] = (eventsByType[eventName] || 0) + 1
            })
          },
        })
      }

      notices.push(
        'interactions and unique_callers count direct top-level transactions (tx.to === contract_address) and exclude internal calls and reverted transactions (status=0).',
      )
      if (failedTransactionsExcluded > 0) {
        notices.push(`Excluded ${failedTransactionsExcluded.toLocaleString()} reverted transactions (status=0).`)
      }

      const summary = {
        contract_address: normalizedContract,
        timeframe: {
          from_block: requestedFromBlock,
          to_block: requestedToBlock,
          analyzed_from_block: analyzedFromBlock,
          analyzed_to_block: analyzedToBlock,
          description: windowDescription,
        },
        mode,
        interactions: {
          total_transactions: totalTransactions,
          unique_callers: callerCounts.size,
          failed_transactions_excluded: failedTransactionsExcluded,
          scope: 'direct_top_level_successful_transactions',
          top_callers: topCallers,
          // Removed all_callers: massive array that bloats response unnecessarily
        },
        events: include_events
          ? {
              total_events: totalEvents,
              unique_event_types: Object.keys(eventsByType).length,
              events_by_type: eventsByType,
            }
          : null,
      }

      return formatResult(
        summary,
        [
          `Contract ${normalizedContract}: ${totalTransactions} direct interactions from ${callerCounts.size} unique callers${include_events ? `, ${totalEvents} events` : ''}`,
          ...(!windowComplete
            ? [
                `Partial fast-mode coverage: analyzed blocks ${analyzedFromBlock}-${analyzedToBlock} of requested ${requestedFromBlock}-${requestedToBlock}.`,
              ]
            : []),
          ...(resolvedWindow.estimated_timeframe
            ? ['Timeframe block bounds were estimated from block-time metadata.']
            : []),
        ].join(' '),
        {
          toolName: 'portal_evm_get_contract_activity',
          notices,
          freshness: buildQueryFreshness({
            finality: 'latest',
            headBlockNumber: head.number,
            windowToBlock: requestedToBlock,
            resolvedWindow,
          }),
          coverage: buildAnalysisCoverage({
            windowFromBlock: requestedFromBlock,
            windowToBlock: requestedToBlock,
            analyzedFromBlock,
            analyzedToBlock,
          }),
          execution: buildExecutionMetadata({
            mode,
            result_scope: windowComplete ? 'complete_window' : 'partial_window',
            requested_blocks: Math.max(0, requestedToBlock - requestedFromBlock + 1),
            analyzed_blocks: Math.max(0, analyzedToBlock - analyzedFromBlock + 1),
            estimated_scan_blocks: Math.max(0, analyzedToBlock - analyzedFromBlock + 1),
            from_block: analyzedFromBlock,
            to_block: analyzedToBlock,
            range_kind: resolvedWindow.range_kind,
            notes: [include_events ? 'Event summaries were included.' : 'Event summaries were disabled.'],
          }),
          metadata: {
            network: dataset,
            dataset,
            from_block: analyzedFromBlock,
            to_block: analyzedToBlock,
            ...(!windowComplete
              ? {
                  requested_from_block: requestedFromBlock,
                  requested_to_block: requestedToBlock,
                }
              : {}),
            query_start_time: queryStartTime,
          },
        },
      )
    },
  )
}
