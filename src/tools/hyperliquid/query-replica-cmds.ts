import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { resolveDataset, validateBlockRange } from '../../cache/datasets.js'
import { PORTAL_URL } from '../../constants/index.js'
import { portalFetchRecentRecordsWithScan } from '../../helpers/fetch.js'
import { formatResult } from '../../helpers/format.js'
import { registerPortalTool } from '../../helpers/mcp-registration.js'
import { normalizeHyperliquidReplicaCmdResult } from '../../helpers/normalized-results.js'
import {
  buildPaginationInfo,
  decodeRecentPageCursor,
  encodeRecentPageCursor,
  paginateAscendingItems,
} from '../../helpers/pagination.js'
import {
  buildChronologicalPageOrdering,
  buildQueryCoverage,
  buildQueryFreshness,
} from '../../helpers/result-metadata.js'
import {
  type ResolvedBlockWindow,
  type TimestampInput,
  getTimestampWindowNotices,
  resolveTimeframeOrBlocks,
} from '../../helpers/timeframe.js'
import { buildExecutionMetadata, buildToolDescription } from '../../helpers/tool-ux.js'
import { assertHyperliquidDataset, normalizeHyperliquidAddresses } from './dataset-guard.js'

// ============================================================================
// Tool: Query Hyperliquid Replica Commands
// ============================================================================

type HyperliquidReplicaRequest = {
  timeframe?: string
  from_timestamp?: TimestampInput
  to_timestamp?: TimestampInput
  limit: number
  finalized_only: boolean
  action_type?: Array<'order' | 'cancel' | 'cancelByCloid' | 'batchModify' | 'transfer' | 'withdraw' | 'updateLeverage'>
  user?: string[]
  vault_address?: string[]
  status?: 'ok' | 'err'
  from_lookup?: ResolvedBlockWindow['from_lookup']
  to_lookup?: ResolvedBlockWindow['to_lookup']
  estimated_timeframe?: ResolvedBlockWindow['estimated_timeframe']
}

type HyperliquidActionItem = Record<string, unknown> & {
  block_number?: number
  actionIndex?: number
}

function getBlockNumber(item: HyperliquidActionItem): number | undefined {
  return typeof item.block_number === 'number' ? item.block_number : undefined
}

function getActionIndex(item: HyperliquidActionItem): number {
  if (typeof item.actionIndex === 'number') return item.actionIndex
  if (typeof item.actionIndex === 'string') {
    const parsed = Number(item.actionIndex)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function sortActions(items: HyperliquidActionItem[]) {
  return items.sort((left, right) => {
    const leftBlock = getBlockNumber(left) ?? 0
    const rightBlock = getBlockNumber(right) ?? 0
    if (leftBlock !== rightBlock) return leftBlock - rightBlock

    const leftIndex = getActionIndex(left)
    const rightIndex = getActionIndex(right)
    if (leftIndex !== rightIndex) return leftIndex - rightIndex

    return String(left.user ?? '').localeCompare(String(right.user ?? ''))
  })
}

export function registerQueryHyperliquidReplicaCmdsTool(server: McpServer) {
  registerPortalTool(
    server,
    'portal_debug_hyperliquid_query_replica_commands',
    buildToolDescription('portal_debug_hyperliquid_query_replica_commands'),
    {
      network: z
        .string()
        .optional()
        .default('hyperliquid-replica-cmds')
        .describe("Network name (default: 'hyperliquid-replica-cmds'). Optional when continuing with cursor."),
      timeframe: z.string().optional().describe("Time range (e.g., '1h', '24h'). Alternative to from_block/to_block."),
      from_block: z.number().optional().describe('Starting block number (use this OR timeframe)'),
      to_block: z.number().optional().describe('Ending block number'),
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
      finalized_only: z.boolean().optional().default(false).describe('Only query finalized blocks'),
      action_type: z
        .array(z.enum(['order', 'cancel', 'cancelByCloid', 'batchModify', 'transfer', 'withdraw', 'updateLeverage']))
        .optional()
        .describe('Action types to filter'),
      user: z.array(z.string()).optional().describe('User wallet addresses (0x-prefixed, lowercase)'),
      vault_address: z.array(z.string()).optional().describe('Vault addresses (0x-prefixed, lowercase)'),
      status: z.enum(['ok', 'err']).optional().describe('Filter by action status'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1)
        .optional()
        .default(1)
        .describe(
          'Max actions to return (1). Replica command payloads can contain large batches, so this exact one-record cursor page is the verified safe response budget.',
        ),
      cursor: z.string().optional().describe('Continuation cursor from a previous response'),
    },
    async ({
      network,
      timeframe,
      from_block,
      to_block,
      from_timestamp,
      to_timestamp,
      finalized_only,
      action_type,
      user,
      vault_address,
      status,
      limit,
      cursor,
    }) => {
      const queryStartTime = Date.now()
      const paginationCursor = cursor
        ? decodeRecentPageCursor<HyperliquidReplicaRequest>(cursor, 'portal_debug_hyperliquid_query_replica_commands')
        : undefined
      let dataset = paginationCursor?.dataset ?? (network ? await resolveDataset(network) : 'hyperliquid-replica-cmds')
      assertHyperliquidDataset('portal_debug_hyperliquid_query_replica_commands', dataset, 'hyperliquidReplicaCmds')
      if (paginationCursor) {
        dataset = paginationCursor.dataset
        timeframe = paginationCursor.request.timeframe
        from_timestamp = paginationCursor.request.from_timestamp
        to_timestamp = paginationCursor.request.to_timestamp
        limit = paginationCursor.request.limit
        finalized_only = paginationCursor.request.finalized_only
        action_type = paginationCursor.request.action_type
        user = paginationCursor.request.user
        vault_address = paginationCursor.request.vault_address
        status = paginationCursor.request.status
      }
      const userFilter = normalizeHyperliquidAddresses(user)
      const vaultFilter = normalizeHyperliquidAddresses(vault_address)

      // Resolve timeframe or use explicit blocks
      const resolvedBlocks = paginationCursor
        ? {
            from_block: paginationCursor.window_from_block,
            to_block: paginationCursor.window_to_block,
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
        : await resolveTimeframeOrBlocks({
            dataset,
            timeframe,
            from_block,
            to_block,
            from_timestamp,
            to_timestamp,
          })
      const resolvedFromBlock = resolvedBlocks.from_block
      const resolvedToBlock = resolvedBlocks.to_block

      const { validatedToBlock: endBlock, head } = await validateBlockRange(
        dataset,
        resolvedFromBlock,
        resolvedToBlock ?? Number.MAX_SAFE_INTEGER,
        finalized_only,
      )
      const pageToBlock = paginationCursor?.page_to_block ?? endBlock

      // Build action filter
      const actionFilter: Record<string, unknown> = {}
      if (action_type) actionFilter.actionType = action_type
      if (userFilter) actionFilter.user = userFilter
      if (vaultFilter) actionFilter.vaultAddress = vaultFilter
      if (status) actionFilter.status = status

      const query = {
        type: 'hyperliquidReplicaCmds',
        fromBlock: resolvedFromBlock,
        toBlock: pageToBlock,
        fields: {
          block: { number: true, timestamp: true },
          action: {
            actionIndex: true,
            user: true,
            action: true,
            nonce: true,
            vaultAddress: true,
            status: true,
            response: true,
          },
        },
        actions: [actionFilter],
      }

      const cursorSkip = paginationCursor?.skip_inclusive_block ?? 0
      const fetchLimit = limit + cursorSkip + 1
      const { records: results, scan: recentScan } = await portalFetchRecentRecordsWithScan(
        `${PORTAL_URL}/datasets/${dataset}/stream`,
        query,
        {
          itemKeys: ['actions'],
          limit: fetchLimit,
          // Replica blocks are extremely dense. A small scan chunk prevents one
          // upstream response from materializing tens of megabytes before the
          // one-record page limit can stop the search.
          chunkSize: 1,
          maxBytes: 25 * 1024 * 1024,
        },
      )

      const allActions = sortActions(
        results.flatMap((block: unknown) => {
          const b = block as {
            header?: { number: number; timestamp: number }
            actions?: Record<string, unknown>[]
          }
          return (b.actions || []).map((action) =>
            normalizeHyperliquidReplicaCmdResult({
              ...action,
              ...(b.header?.number !== undefined ? { block_number: b.header.number } : {}),
              ...(b.header?.timestamp !== undefined ? { block_timestamp: b.header.timestamp } : {}),
            }),
          )
        }) as HyperliquidActionItem[],
      )
      const page = paginateAscendingItems(
        allActions,
        limit,
        getBlockNumber,
        paginationCursor
          ? {
              page_to_block: paginationCursor.page_to_block,
              skip_inclusive_block: paginationCursor.skip_inclusive_block,
            }
          : undefined,
      )
      const nextCursor =
        page.hasMore && page.nextBoundary
          ? encodeRecentPageCursor<HyperliquidReplicaRequest>({
              tool: 'portal_debug_hyperliquid_query_replica_commands',
              dataset,
              request: {
                ...(timeframe ? { timeframe } : {}),
                ...(from_timestamp !== undefined ? { from_timestamp } : {}),
                ...(to_timestamp !== undefined ? { to_timestamp } : {}),
                limit,
                finalized_only,
                ...(action_type ? { action_type } : {}),
                ...(user ? { user } : {}),
                ...(vault_address ? { vault_address } : {}),
                ...(status ? { status } : {}),
                ...(resolvedBlocks.from_lookup ? { from_lookup: resolvedBlocks.from_lookup } : {}),
                ...(resolvedBlocks.to_lookup ? { to_lookup: resolvedBlocks.to_lookup } : {}),
                ...(resolvedBlocks.estimated_timeframe
                  ? { estimated_timeframe: resolvedBlocks.estimated_timeframe }
                  : {}),
              },
              window_from_block: resolvedFromBlock,
              window_to_block: endBlock,
              page_to_block: page.nextBoundary.page_to_block,
              skip_inclusive_block: page.nextBoundary.skip_inclusive_block,
            })
          : undefined
      const notices = getTimestampWindowNotices(resolvedBlocks)
      if (nextCursor) notices.push('Older results are available via _pagination.next_cursor.')
      const freshness = buildQueryFreshness({
        finality: finalized_only ? 'finalized' : 'latest',
        headBlockNumber: head.number,
        windowToBlock: endBlock,
        resolvedWindow: resolvedBlocks,
      })
      const coverage = buildQueryCoverage({
        windowFromBlock: resolvedFromBlock,
        windowToBlock: endBlock,
        pageToBlock,
        items: page.pageItems,
        getBlockNumber,
        hasMore: page.hasMore,
        windowComplete: recentScan?.exhausted ?? true,
      })

      return formatResult(
        page.pageItems,
        `Retrieved ${page.pageItems.length} Hyperliquid actions${page.hasMore ? ` from the most recent matching range (preview page limited to ${limit})` : ''}`,
        {
          toolName: 'portal_debug_hyperliquid_query_replica_commands',
          notices,
          pagination: buildPaginationInfo(limit, page.pageItems.length, nextCursor),
          ordering: buildChronologicalPageOrdering({
            sortedBy: 'block_number',
            tieBreakers: ['actionIndex', 'user'],
          }),
          freshness,
          coverage,
          execution: buildExecutionMetadata({
            finalized_only,
            limit,
            from_block: resolvedFromBlock,
            to_block: endBlock,
            page_to_block: pageToBlock,
            range_kind: resolvedBlocks.range_kind,
            normalized_output: true,
          }),
          metadata: {
            network: dataset,
            dataset,
            from_block: resolvedFromBlock,
            to_block: pageToBlock,
            query_start_time: queryStartTime,
          },
        },
      )
    },
  )
}
