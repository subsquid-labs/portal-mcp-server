import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { resolveDataset, validateBlockRange } from '../../cache/datasets.js'
import { type TableColumnDescriptor, buildTableDescriptor } from '../../helpers/chart-metadata.js'
import { formatResult } from '../../helpers/format.js'
import { registerPortalTool } from '../../helpers/mcp-registration.js'
import { normalizeHyperliquidFillResult } from '../../helpers/normalized-results.js'
import {
  buildPaginationInfo,
  decodeRecentPageCursor,
  encodeRecentPageCursor,
  paginateAscendingItems,
} from '../../helpers/pagination.js'
import { type ResponseFormat, applyResponseFormat, resolveDefaultResponseFormat } from '../../helpers/response-modes.js'
import {
  buildChronologicalPageOrdering,
  buildQueryCoverage,
  buildQueryFreshness,
} from '../../helpers/result-metadata.js'
import {
  type BlockAtTimestampResult,
  type EstimatedTimeframeResolution,
  type TimestampInput,
  getTimestampWindowNotices,
  resolveTimeframeOrBlocks,
} from '../../helpers/timeframe.js'
import { buildExecutionMetadata, buildToolDescription } from '../../helpers/tool-ux.js'
import { buildMetricCard, buildPortalUi, buildTablePanel, buildTimelinePanel } from '../../helpers/ui-metadata.js'
import { assertHyperliquidDataset, normalizeHyperliquidAddresses } from './dataset-guard.js'
import { fetchRecentHyperliquidFillBlocks } from './fill-stream.js'

// ============================================================================
// Tool: Query Hyperliquid Fills
// ============================================================================

type HyperliquidFillsRequest = {
  timeframe?: string
  from_timestamp?: TimestampInput
  to_timestamp?: TimestampInput
  limit: number
  finalized_only: boolean
  user?: string[]
  coin?: string[]
  dir?: string[]
  builder?: string[]
  fee_token?: string[]
  cloid?: string[]
  include_pnl: boolean
  include_builder_info: boolean
  response_format: ResponseFormat
  from_lookup?: BlockAtTimestampResult
  to_lookup?: BlockAtTimestampResult
  estimated_timeframe?: EstimatedTimeframeResolution
}

type HyperliquidFillItem = Record<string, unknown> & {
  block_number?: number
  fillIndex?: number
  hash?: string
}

const SAFE_FILL_PAGE_SIZE = 25
const RETAINED_FILL_LIMIT_MAX = 200

function getBlockNumber(item: HyperliquidFillItem): number | undefined {
  return typeof item.block_number === 'number' ? item.block_number : undefined
}

function getFillIndex(item: HyperliquidFillItem): number {
  if (typeof item.fillIndex === 'number') return item.fillIndex
  if (typeof item.fillIndex === 'string') {
    const parsed = Number(item.fillIndex)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function sortFills(items: HyperliquidFillItem[]) {
  return items.sort((left, right) => {
    const leftBlock = getBlockNumber(left) ?? 0
    const rightBlock = getBlockNumber(right) ?? 0
    if (leftBlock !== rightBlock) return leftBlock - rightBlock

    const leftIndex = getFillIndex(left)
    const rightIndex = getFillIndex(right)
    if (leftIndex !== rightIndex) return leftIndex - rightIndex

    return String(left.hash ?? '').localeCompare(String(right.hash ?? ''))
  })
}

function buildHyperliquidFillTable(params: { rowCount: number; includePnl: boolean; includeBuilderInfo: boolean }) {
  const columns: TableColumnDescriptor[] = [
    { key: 'timestamp_human', label: 'Time', kind: 'time', format: 'timestamp_human' },
    { key: 'coin', label: 'Coin', kind: 'dimension' },
    { key: 'dir', label: 'Direction', kind: 'dimension' },
    { key: 'side', label: 'Side', kind: 'dimension' },
    { key: 'px', label: 'Price', kind: 'metric', format: 'currency_usd', unit: 'USD', align: 'right' },
    { key: 'sz', label: 'Size', kind: 'metric', format: 'decimal', align: 'right' },
    { key: 'fee', label: 'Fee', kind: 'metric', format: 'currency_usd', unit: 'USD', align: 'right' },
  ]

  if (params.includePnl) {
    columns.push({
      key: 'closedPnl',
      label: 'Closed PnL',
      kind: 'metric',
      format: 'currency_usd',
      unit: 'USD',
      align: 'right',
    })
  }

  columns.push({ key: 'sender', path: 'sender', label: 'Trader', kind: 'dimension', format: 'address' })

  if (params.includeBuilderInfo) {
    columns.push({ key: 'builder', label: 'Builder', kind: 'dimension', format: 'address' })
  }

  columns.push({ key: 'block_number', label: 'Block', kind: 'metric', format: 'integer', align: 'right' })

  return buildTableDescriptor({
    id: 'fills',
    dataKey: 'items',
    rowCount: params.rowCount,
    title: 'Hyperliquid fills',
    subtitle: 'Chronological raw fills for the selected page',
    keyField: 'primary_id',
    defaultSort: { key: 'timestamp', direction: 'asc' },
    dense: true,
    columns,
  })
}

function buildHyperliquidFillUi(params: { title: string; subtitle: string; nextCursor?: string }) {
  return buildPortalUi({
    version: 'portal_ui_v1',
    layout: 'split',
    density: 'compact',
    design_intent: 'activity_investigator',
    headline: {
      title: params.title,
      subtitle: params.subtitle,
    },
    metric_cards: [
      buildMetricCard({
        id: 'visible-fills',
        label: 'Visible fills',
        value_path: 'page_summary.visible_fills',
        format: 'integer',
        emphasis: 'primary',
      }),
    ],
    panels: [
      buildTimelinePanel({
        id: 'fills-timeline',
        kind: 'timeline_panel',
        title: 'Fill timeline',
        subtitle: 'Chronological fills with coin, direction, and trader context.',
        data_key: 'items',
        timestamp_key: 'timestamp_human',
        title_key: 'coin',
        subtitle_keys: ['dir', 'sender', 'px', 'sz'],
        badge_key: 'record_type',
        emphasis: 'primary',
      }),
      buildTablePanel({
        id: 'fills-table',
        kind: 'table_panel',
        title: 'Fill table',
        subtitle: 'Exact rows for the current fill page.',
        table_id: 'fills',
      }),
    ],
    follow_up_actions: [
      ...(params.nextCursor
        ? [{ label: 'Load older fills', intent: 'continue' as const, target: '_pagination.next_cursor' }]
        : []),
      { label: 'Show raw rows', intent: 'show_raw', target: 'items' },
    ],
  })
}

export function registerQueryHyperliquidFillsTool(server: McpServer) {
  registerPortalTool(
    server,
    'portal_hyperliquid_query_fills',
    buildToolDescription('portal_hyperliquid_query_fills'),
    {
      network: z
        .string()
        .optional()
        .default('hyperliquid-fills')
        .describe("Network name (default: 'hyperliquid-fills'). Optional when continuing with cursor."),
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
      user: z.array(z.string()).optional().describe('Trader wallet addresses (0x-prefixed, lowercase)'),
      coin: z.array(z.string()).optional().describe('Asset symbols (e.g., "ETH", "BTC", "SOL")'),
      dir: z
        .array(z.string())
        .optional()
        .describe('Trade direction: "Open Long", "Close Long", "Open Short", "Close Short"'),
      builder: z.array(z.string()).optional().describe('Builder addresses (0x-prefixed, lowercase)'),
      fee_token: z.array(z.string()).optional().describe('Fee token symbols'),
      cloid: z.array(z.string()).optional().describe('Client order IDs (0x-prefixed hex)'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(RETAINED_FILL_LIMIT_MAX)
        .optional()
        .default(20)
        .describe(
          'Requested fills per page (default: 20). Values up to the retained compatibility maximum of 200 are accepted, while each response is safely capped at 25 rows and remains cursorable.',
        ),
      include_pnl: z.boolean().optional().default(true).describe('Include closedPnl and startPosition fields'),
      include_builder_info: z.boolean().optional().default(false).describe('Include builder and builderFee fields'),
      response_format: z
        .enum(['full', 'compact', 'summary'])
        .optional()
        .describe(
          "Response format: defaults to 'compact' for chat-friendly output. Use 'summary' for aggregate stats or 'full' when you truly need every fill field.",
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
      user,
      coin,
      dir,
      builder,
      fee_token,
      cloid,
      limit,
      include_pnl,
      include_builder_info,
      response_format,
      cursor,
    }) => {
      const queryStartTime = Date.now()
      const paginationCursor = cursor
        ? decodeRecentPageCursor<HyperliquidFillsRequest>(cursor, 'portal_hyperliquid_query_fills')
        : undefined
      let dataset = paginationCursor?.dataset ?? (network ? await resolveDataset(network) : 'hyperliquid-fills')
      assertHyperliquidDataset('portal_hyperliquid_query_fills', dataset, 'hyperliquidFills')
      const userFilter = normalizeHyperliquidAddresses(user)
      const builderFilter = normalizeHyperliquidAddresses(builder)
      if (paginationCursor) {
        dataset = paginationCursor.dataset
        timeframe = paginationCursor.request.timeframe
        from_timestamp = paginationCursor.request.from_timestamp
        to_timestamp = paginationCursor.request.to_timestamp
        limit = paginationCursor.request.limit
        finalized_only = paginationCursor.request.finalized_only
        user = paginationCursor.request.user
        coin = paginationCursor.request.coin
        dir = paginationCursor.request.dir
        builder = paginationCursor.request.builder
        fee_token = paginationCursor.request.fee_token
        cloid = paginationCursor.request.cloid
        include_pnl = paginationCursor.request.include_pnl
        include_builder_info = paginationCursor.request.include_builder_info
        response_format = paginationCursor.request.response_format
      }
      const requestedLimit = limit
      const pageLimit = Math.min(requestedLimit, SAFE_FILL_PAGE_SIZE)
      const effectiveResponseFormat = resolveDefaultResponseFormat(response_format)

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

      // Build fill filter
      const fillFilter: Record<string, unknown> = {}
      if (userFilter) fillFilter.user = userFilter
      if (coin) fillFilter.coin = coin
      if (dir) fillFilter.dir = dir
      if (builderFilter) fillFilter.builder = builderFilter
      if (fee_token) fillFilter.feeToken = fee_token
      if (cloid) fillFilter.cloid = cloid

      // Build field selection
      const fillFields: Record<string, boolean> = {
        fillIndex: true,
        user: true,
        coin: true,
        px: true,
        sz: true,
        side: true,
        dir: true,
        fee: true,
        oid: true,
        time: true,
        tid: true,
        crossed: true,
        hash: true,
        cloid: true,
        feeToken: true,
      }

      /* A summary reports total_realized_pnl, which it can only do if closedPnl
         was requested. With include_pnl off it summed absent values and answered
         a confident 0 over fills that closed real positions, so a summary asks
         for the field whatever the flag says. The rows the caller sees still
         follow the flag: the summary replaces them rather than listing them. */
      if (include_pnl || effectiveResponseFormat === 'summary') {
        fillFields.closedPnl = true
        fillFields.startPosition = true
      }

      if (include_builder_info) {
        fillFields.builderFee = true
        fillFields.builder = true
        fillFields.twapId = true
      }

      const hasFilters = !!(user || coin || dir || builder || fee_token || cloid)
      const cursorSkip = paginationCursor?.skip_inclusive_block ?? 0
      const fetchLimit = pageLimit + cursorSkip + 1
      const recentFetch = await fetchRecentHyperliquidFillBlocks({
        dataset,
        fromBlock: resolvedFromBlock,
        toBlock: pageToBlock,
        fillFilter,
        fillFields,
        limit: fetchLimit,
        initialChunkSize: hasFilters ? 250 : 100,
        maxChunkSize: hasFilters ? 40_000 : 5_000,
        maxBytes: 100 * 1024 * 1024,
      })
      const results = recentFetch.blocks

      const allFills = sortFills(
        results.flatMap((block: unknown) => {
          const b = block as {
            header?: { number: number; timestamp: number }
            fills?: Record<string, unknown>[]
          }
          return (b.fills || []).map((fill) =>
            normalizeHyperliquidFillResult({
              ...fill,
              ...(b.header?.number !== undefined ? { block_number: b.header.number } : {}),
              ...(b.header?.timestamp !== undefined ? { block_timestamp: b.header.timestamp } : {}),
            }),
          )
        }) as HyperliquidFillItem[],
      )
      const page = paginateAscendingItems(
        allFills,
        pageLimit,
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
          ? encodeRecentPageCursor<HyperliquidFillsRequest>({
              tool: 'portal_hyperliquid_query_fills',
              dataset,
              request: {
                ...(timeframe ? { timeframe } : {}),
                ...(from_timestamp !== undefined ? { from_timestamp } : {}),
                ...(to_timestamp !== undefined ? { to_timestamp } : {}),
                limit: pageLimit,
                finalized_only,
                ...(user ? { user } : {}),
                ...(coin ? { coin } : {}),
                ...(dir ? { dir } : {}),
                ...(builder ? { builder } : {}),
                ...(fee_token ? { fee_token } : {}),
                ...(cloid ? { cloid } : {}),
                include_pnl,
                include_builder_info,
                response_format: effectiveResponseFormat,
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

      const formattedData = applyResponseFormat(page.pageItems, effectiveResponseFormat, 'hyperliquid_fills')
      const notices = getTimestampWindowNotices(resolvedBlocks)
      if (effectiveResponseFormat === 'summary') {
        notices.push(
          userFilter?.length
            ? 'Summary aggregates cover only the returned fill page, not the full window when more pages exist.'
            : 'Summary aggregates cover only the returned fill page; total_volume_usd sums per-account fill notional across both counterparties (use taker_volume_usd for single-sided taker fills on this page, or portal_hyperliquid_get_analytics for full-window market volume).',
        )
      }
      if (requestedLimit > pageLimit) {
        notices.push(
          `Accepted the retained limit ${requestedLimit} for installed-client compatibility and returned a safe ${pageLimit}-row page. Continue with _pagination.next_cursor for older fills.`,
        )
      }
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
        windowComplete: recentFetch.exhausted,
      })

      const showFillPresentation = Array.isArray(formattedData)
      const fillTable = showFillPresentation
        ? buildHyperliquidFillTable({
            rowCount: page.pageItems.length,
            includePnl: include_pnl,
            includeBuilderInfo: include_builder_info,
          })
        : undefined
      const responsePayload =
        showFillPresentation && fillTable
          ? {
              page_summary: {
                visible_fills: page.pageItems.length,
              },
              items: formattedData,
              tables: [fillTable],
            }
          : formattedData

      return formatResult(
        responsePayload,
        `Retrieved ${page.pageItems.length} Hyperliquid fills${page.hasMore ? ` from the most recent matching range (preview page limited to ${pageLimit})` : ''}`,
        {
          toolName: 'portal_hyperliquid_query_fills',
          notices,
          pagination: buildPaginationInfo(pageLimit, page.pageItems.length, nextCursor),
          ordering: buildChronologicalPageOrdering({
            sortedBy: 'block_number',
            tieBreakers: ['time', 'coin', 'user'],
          }),
          freshness,
          coverage,
          execution: buildExecutionMetadata({
            response_format: effectiveResponseFormat,
            finalized_only,
            limit: pageLimit,
            ...(requestedLimit !== pageLimit ? { requested_limit: requestedLimit } : {}),
            from_block: resolvedFromBlock,
            to_block: endBlock,
            page_to_block: pageToBlock,
            range_kind: resolvedBlocks.range_kind,
            normalized_output: true,
            notes: [
              include_pnl || include_builder_info
                ? 'Additional fill context was requested with include flags.'
                : 'Using the lightweight fill view.',
              `Adaptive recent scan fetched ${recentFetch.returnedFills.toLocaleString()} fill(s) across ${recentFetch.chunksFetched} chunk(s) to build this page.`,
              recentFetch.chunkSizeExpanded
                ? 'Chunk size expanded during the backward scan because early chunks did not contain enough matching fills.'
                : 'The first recent chunk already contained enough matching fills for this page.',
            ],
          }),
          ...(showFillPresentation && fillTable
            ? {
                ui: buildHyperliquidFillUi({
                  title: 'Recent Hyperliquid fills',
                  subtitle: 'Raw fills with a timeline-first view plus exact rows for the current page.',
                  nextCursor,
                }),
                llm: {
                  answer_sequence: ['page_summary', 'items', '_pagination.next_cursor'],
                  parser_notes: [
                    'items is a chronological page ordered oldest_to_newest, so the latest visible fill is the last row.',
                    'Use the fills table or timeline metadata directly instead of inferring a chart or grid from the raw rows.',
                  ],
                },
              }
            : {}),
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
