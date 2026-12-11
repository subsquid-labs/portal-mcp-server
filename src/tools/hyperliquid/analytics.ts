import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { resolveDataset, validateBlockRange } from '../../cache/datasets.js'
import { buildTableDescriptor } from '../../helpers/chart-metadata.js'
import { ActionableError } from '../../helpers/errors.js'
import {
  EXACT_DECIMAL_ZERO,
  type ExactDecimal,
  addExactDecimals,
  compareExactDecimals,
  formatExactDecimal,
  multiplyExactDecimals,
  parseExactDecimal,
} from '../../helpers/exact-decimal.js'
import { formatNumber, formatPct, formatResult, formatUSD, shortenAddress } from '../../helpers/format.js'
import { hashString53 } from '../../helpers/hash.js'
import {
  HYPERLIQUID_FEE_NOTICE,
  type HyperliquidBuilderFeeAccumulator,
  type HyperliquidFeeAccumulator,
  accumulateHyperliquidBuilderFee,
  accumulateHyperliquidFee,
  createHyperliquidBuilderFeeAccumulator,
  createHyperliquidFeeAccumulator,
  summarizeHyperliquidBuilderFees,
  summarizeHyperliquidFees,
} from '../../helpers/hyperliquid-fees.js'
import { registerPortalTool } from '../../helpers/mcp-registration.js'
import { buildPaginationInfo, decodeCursor, encodeCursor } from '../../helpers/pagination.js'
import {
  type SharedPortalWork,
  getPortalRequestSignal,
  runAsSharedPortalWork,
  waitForSharedPortalWork,
} from '../../helpers/request-context.js'
import type { ResponseFormat } from '../../helpers/response-modes.js'
import { buildAnalysisCoverage, buildQueryFreshness } from '../../helpers/result-metadata.js'
import { buildPercentileSummary } from '../../helpers/statistics.js'
import {
  type BlockAtTimestampResult,
  type EstimatedTimeframeResolution,
  type TimestampInput,
  getTimestampWindowNotices,
  resolveTimeframeOrBlocks,
} from '../../helpers/timeframe.js'
import { buildExecutionMetadata, buildToolDescription } from '../../helpers/tool-ux.js'
import { buildMetricCard, buildPortalUi, buildRankedBarsPanel, buildTablePanel } from '../../helpers/ui-metadata.js'
import { assertHyperliquidDataset } from './dataset-guard.js'
import { visitHyperliquidFillBlocks } from './fill-stream.js'

// ============================================================================
// Tool: Hyperliquid Analytics Dashboard
// ============================================================================

function toSeconds(ts: number): number {
  if (ts > 1e12) return Math.floor(ts / 1000)
  return ts
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function exactToRoundedUsd(value: ExactDecimal): number {
  return parseFloat(Number(formatExactDecimal(value)).toFixed(2))
}

const TOP_COINS = ['BTC', 'ETH', 'SOL', 'HYPE']
const MAX_VOLUME_COINS = 12
const MAX_TOP_TRADERS = 8
const MAX_TOP_PNL = 5
const DEFAULT_ANALYTICS_SECTION_LIMIT = 6
const MAX_ANALYTICS_BLOCKS = 500000
const FAST_MODE_MAX_ANALYTICS_BLOCKS = 100000
const FAST_MODE_COMPLETE_WINDOW_BLOCKS = 250000
const HYPERLIQUID_ANALYTICS_FAST_INITIAL_CHUNK_SIZE = 20_000
type HyperliquidCoinTotals = {
  fills: number
  takerFills: number
  makerFills: number
  unknownCrossedFills: number
  volume: number
  marketVolume: number
  exactVolume: ExactDecimal
  exactMarketVolume: ExactDecimal
  traders: Set<number>
  pnl: number
  exactPnl: ExactDecimal
  fees: HyperliquidFeeAccumulator
  builderFees: HyperliquidBuilderFeeAccumulator
  longs: number
  shorts: number
  takerOpenLongVolume: number
  takerOpenShortVolume: number
  liquidations: null
  liqVolume: null
}

type HyperliquidTraderTotals = {
  fills: number
  volume: number
  pnl: number
  exactVolume: ExactDecimal
  exactPnl: ExactDecimal
  coins: Set<string>
}

export type HyperliquidFillTotals = {
  traders: Set<number>
  allCoins: Set<string>
  dirCounts: Record<string, number>
  coinData: Map<string, HyperliquidCoinTotals>
  traderData: Map<string, HyperliquidTraderTotals>
  totalFills: number
  takerFills: number
  makerFills: number
  unknownCrossedFills: number
  totalVolume: number
  marketVolume: number
  takerOpenLongVolume: number
  takerOpenShortVolume: number
  fees: HyperliquidFeeAccumulator
  builderFees: HyperliquidBuilderFeeAccumulator
  totalPnl: number
  liquidationCount: null
  liquidationVolume: null
}

export function createFillAccumulator(): HyperliquidFillTotals {
  return {
    traders: new Set<number>(),
    allCoins: new Set<string>(),
    dirCounts: {},
    coinData: new Map(),
    traderData: new Map(),
    totalFills: 0,
    takerFills: 0,
    makerFills: 0,
    unknownCrossedFills: 0,
    totalVolume: 0,
    marketVolume: 0,
    takerOpenLongVolume: 0,
    takerOpenShortVolume: 0,
    fees: createHyperliquidFeeAccumulator(),
    builderFees: createHyperliquidBuilderFeeAccumulator(),
    totalPnl: 0,
    liquidationCount: null,
    liquidationVolume: null,
  }
}

export function accumulateFill(totals: HyperliquidFillTotals, fill: Record<string, unknown>): void {
  const userKey = typeof fill.user === 'string' ? fill.user : undefined
  const coinKey = typeof fill.coin === 'string' ? fill.coin : 'unknown'
  const exactPrice = parseExactDecimal(fill.px)
  const exactSize = parseExactDecimal(fill.sz)
  const exactNotional = exactPrice && exactSize ? multiplyExactDecimals(exactPrice, exactSize) : EXACT_DECIMAL_ZERO
  const exactPnl = parseExactDecimal(fill.closedPnl) ?? EXACT_DECIMAL_ZERO
  const notional = Number(fill.px || 0) * Number(fill.sz || 0)
  const pnl = Number(fill.closedPnl || 0)
  const direction = typeof fill.dir === 'string' ? fill.dir : 'Unknown'
  const crossed = typeof fill.crossed === 'boolean' ? fill.crossed : undefined

  totals.totalFills += 1
  if (crossed === true) {
    totals.takerFills += 1
    totals.marketVolume += notional
    if (direction === 'Open Long') totals.takerOpenLongVolume += notional
    if (direction === 'Open Short') totals.takerOpenShortVolume += notional
  } else if (crossed === false) {
    totals.makerFills += 1
  } else {
    totals.unknownCrossedFills += 1
  }
  if (userKey) totals.traders.add(hashString53(userKey))
  if (coinKey) totals.allCoins.add(coinKey)
  totals.totalVolume += notional
  accumulateHyperliquidFee(totals.fees, fill)
  accumulateHyperliquidBuilderFee(totals.builderFees, fill)
  totals.totalPnl += pnl
  totals.dirCounts[direction] = (totals.dirCounts[direction] || 0) + 1

  let cd = totals.coinData.get(coinKey)
  if (!cd) {
    cd = {
      fills: 0,
      takerFills: 0,
      makerFills: 0,
      unknownCrossedFills: 0,
      volume: 0,
      marketVolume: 0,
      exactVolume: EXACT_DECIMAL_ZERO,
      exactMarketVolume: EXACT_DECIMAL_ZERO,
      traders: new Set<number>(),
      pnl: 0,
      exactPnl: EXACT_DECIMAL_ZERO,
      fees: createHyperliquidFeeAccumulator(),
      builderFees: createHyperliquidBuilderFeeAccumulator(),
      longs: 0,
      shorts: 0,
      takerOpenLongVolume: 0,
      takerOpenShortVolume: 0,
      liquidations: null,
      liqVolume: null,
    }
    totals.coinData.set(coinKey, cd)
  }
  cd.fills += 1
  if (crossed === true) {
    cd.takerFills += 1
    cd.marketVolume += notional
    cd.exactMarketVolume = addExactDecimals(cd.exactMarketVolume, exactNotional)
    if (direction === 'Open Long') cd.takerOpenLongVolume += notional
    if (direction === 'Open Short') cd.takerOpenShortVolume += notional
  } else if (crossed === false) {
    cd.makerFills += 1
  } else {
    cd.unknownCrossedFills += 1
  }
  cd.volume += notional
  cd.exactVolume = addExactDecimals(cd.exactVolume, exactNotional)
  if (userKey) cd.traders.add(hashString53(userKey))
  cd.pnl += pnl
  cd.exactPnl = addExactDecimals(cd.exactPnl, exactPnl)
  accumulateHyperliquidFee(cd.fees, fill)
  accumulateHyperliquidBuilderFee(cd.builderFees, fill)
  if (direction === 'Open Long') cd.longs += 1
  if (direction === 'Open Short') cd.shorts += 1

  if (userKey) {
    let td = totals.traderData.get(userKey)
    if (!td) {
      td = {
        fills: 0,
        volume: 0,
        pnl: 0,
        exactVolume: EXACT_DECIMAL_ZERO,
        exactPnl: EXACT_DECIMAL_ZERO,
        coins: new Set(),
      }
      totals.traderData.set(userKey, td)
    }
    td.fills += 1
    td.volume += notional
    td.pnl += pnl
    td.exactVolume = addExactDecimals(td.exactVolume, exactNotional)
    td.exactPnl = addExactDecimals(td.exactPnl, exactPnl)
    if (coinKey) td.coins.add(coinKey)
  }
}

const LIQUIDATION_NOTICE =
  'Liquidation counts and volume are unavailable because Portal fills omit Hyperliquid liquidation metadata; market liquidations cannot be distinguished from ordinary closes (only backstop liquidations appear in dir), and position flips are not liquidations.'
const MARKET_VOLUME_NOTICE =
  "Market volume (total_volume_usd and volume_by_coin.volume_usd) is deduplicated single-sided taker trade volume (crossed=true). Per-account fill notional across both counterparties is reported separately in total_fill_notional_usd, and top_traders_by_volume sums each trader's own maker and taker fills."
const MISSING_CROSSED_VOLUME_NOTICE =
  'Single-sided market volume is unavailable because one or more fills omitted the crossed flag. Per-account fill notional across all rows is reported in total_fill_notional_usd.'
const LONG_SHORT_NOTICE =
  'long_short_ratio measures taker opening USD notional (Open Long vs Open Short where crossed=true), not open interest or total net positioning. Unweighted open-fill counts across all rows are reported in open_fill_count_ratio.'
const TIMESTAMP_INCLUSIVE_NOTICE =
  'Explicit timestamp bounds are inclusive of the start and end second ([from_timestamp, to_timestamp]); subtract 1 second from to_timestamp for a half-open window.'

function computeTakerOpeningBias(longNotional: number, shortNotional: number, crossedAvailable: boolean) {
  if (!crossedAvailable) {
    return {
      ratio: null as number | null,
      label: 'Unavailable',
      basis: 'unavailable_missing_crossed' as const,
    }
  }
  if (longNotional === 0 && shortNotional === 0) {
    return {
      ratio: null as number | null,
      label: 'No opening fills',
      basis: 'taker_opening_notional' as const,
    }
  }
  const rawRatio = shortNotional > 0 ? longNotional / shortNotional : null
  return {
    ratio: rawRatio === null ? null : parseFloat(rawRatio.toFixed(3)),
    label: rawRatio === null || rawRatio > 1.05 ? 'Long-biased' : rawRatio < 0.95 ? 'Short-biased' : 'Balanced',
    basis: 'taker_opening_notional' as const,
  }
}

const HYPERLIQUID_ANALYTICS_DEEP_INITIAL_CHUNK_SIZE = 40_000
const HYPERLIQUID_ANALYTICS_CACHE_TTL_MS = 30_000
const HYPERLIQUID_ANALYTICS_CACHE_MAX_ENTRIES = 8

type HyperliquidAnalyticsCursorRequest = {
  timeframe?: string
  mode: 'fast' | 'deep'
  coin?: string[]
  response_format: ResponseFormat
  section_limit?: number
  window_from_block: number
  window_to_block: number
  range_kind: 'timeframe' | 'block_range' | 'timestamp_range'
  from_timestamp?: TimestampInput
  to_timestamp?: TimestampInput
  from_lookup?: BlockAtTimestampResult
  to_lookup?: BlockAtTimestampResult
  estimated_timeframe?: EstimatedTimeframeResolution
}

type HyperliquidAnalyticsCursor = {
  tool: 'portal_hyperliquid_get_analytics'
  dataset: string
  request: HyperliquidAnalyticsCursorRequest
  offsets: {
    volume_by_coin: number
    top_traders_by_volume: number
    top_pnl_winners: number
    top_pnl_losers: number
  }
}

type CachedHyperliquidAnalyticsResult = {
  key: string
  response: Record<string, any>
  summary: string
  notices: string[]
  dataset: string
  fromBlock: number
  toBlock: number
  cachedAt: number
}

type PendingHyperliquidAnalyticsResult = {
  work: SharedPortalWork<{
    formattedResponse: Record<string, any>
    response: Record<string, any>
    summary: string
    shortSummary: string
    notices: string[]
    effectiveFrom: number
    hasMoreSections: boolean
  }>
}

const hyperliquidAnalyticsCache = new Map<string, CachedHyperliquidAnalyticsResult>()
const pendingHyperliquidAnalyticsResults = new Map<string, PendingHyperliquidAnalyticsResult>()

function getCachedHyperliquidAnalyticsResult(cacheKey: string): CachedHyperliquidAnalyticsResult | undefined {
  const cached = hyperliquidAnalyticsCache.get(cacheKey)
  if (!cached) return undefined
  if (Date.now() - cached.cachedAt > HYPERLIQUID_ANALYTICS_CACHE_TTL_MS) {
    hyperliquidAnalyticsCache.delete(cacheKey)
    return undefined
  }
  return cached
}

function setCachedHyperliquidAnalyticsResult(
  cacheKey: string,
  result: Omit<CachedHyperliquidAnalyticsResult, 'key' | 'cachedAt'>,
): void {
  hyperliquidAnalyticsCache.set(cacheKey, {
    key: cacheKey,
    cachedAt: Date.now(),
    ...result,
  })

  if (hyperliquidAnalyticsCache.size > HYPERLIQUID_ANALYTICS_CACHE_MAX_ENTRIES) {
    const oldestEntry = Array.from(hyperliquidAnalyticsCache.entries()).reduce<
      [string, CachedHyperliquidAnalyticsResult] | undefined
    >((oldest, entry) => {
      if (!oldest || entry[1].cachedAt < oldest[1].cachedAt) return entry
      return oldest
    }, undefined)
    if (oldestEntry) hyperliquidAnalyticsCache.delete(oldestEntry[0])
  }
}

function paginateSection<T>(items: T[], offset: number, limit: number) {
  const pageItems = items.slice(offset, offset + limit)
  const nextOffset = offset + pageItems.length
  return {
    pageItems,
    hasMore: nextOffset < items.length,
    nextOffset,
  }
}

function formatHyperliquidAnalyticsResponse(response: Record<string, any>, responseFormat: ResponseFormat) {
  const internalFields = {
    ...(response._cache ? { _cache: response._cache } : {}),
    ...(response._chunks_fetched !== undefined ? { _chunks_fetched: response._chunks_fetched } : {}),
    ...(response._chunk_size_reduced !== undefined ? { _chunk_size_reduced: response._chunk_size_reduced } : {}),
  }

  const compactOverview = response.overview
    ? {
        mode: response.overview.mode,
        total_fills: response.overview.total_fills,
        matched_trades: response.overview.matched_trades,
        unique_traders: response.overview.unique_traders,
        unique_coins: response.overview.unique_coins,
        total_volume_usd: response.overview.total_volume_usd,
        volume_basis: response.overview.volume_basis,
        total_fill_notional_usd: response.overview.total_fill_notional_usd,
        total_fees_usd: response.overview.total_fees_usd,
        fees_status: response.overview.fees_status,
        fees_by_token: response.overview.fees_by_token,
        unknown_fee_token_fills: response.overview.unknown_fee_token_fills,
        invalid_fee_fills: response.overview.invalid_fee_fills,
        ...(response.overview.fee_notice ? { fee_notice: response.overview.fee_notice } : {}),
        builder_fees_usd: response.overview.builder_fees_usd,
        builder_fees_status: response.overview.builder_fees_status,
        builder_fees_by_token: response.overview.builder_fees_by_token,
        builder_fee_fills: response.overview.builder_fee_fills,
        total_realized_pnl: response.overview.total_realized_pnl,
        long_short_ratio: response.overview.long_short_ratio,
        long_short_label: response.overview.long_short_label,
        long_short_basis: response.overview.long_short_basis,
        open_fill_count_ratio: response.overview.open_fill_count_ratio,
      }
    : undefined

  const compactLiquidations = response.liquidations
    ? {
        status: response.liquidations.status,
        reason: response.liquidations.reason,
        count: response.liquidations.count,
        volume_usd: response.liquidations.volume_usd,
        percentage_of_fills: response.liquidations.percentage_of_fills,
      }
    : undefined

  const compactVolumeRows = Array.isArray(response.volume_by_coin)
    ? response.volume_by_coin.map((item: Record<string, any>) => ({
        rank: item.rank,
        coin: item.coin,
        volume_usd: item.volume_usd,
        fill_notional_usd: item.fill_notional_usd,
        fill_count: item.fill_count,
        matched_trades: item.matched_trades,
        unique_traders: item.unique_traders,
        realized_pnl: item.realized_pnl,
        fees_usd: item.fees_usd,
        fees_status: item.fees_status,
        fees_by_token: item.fees_by_token,
        unknown_fee_token_fills: item.unknown_fee_token_fills,
        invalid_fee_fills: item.invalid_fee_fills,
        builder_fees_usd: item.builder_fees_usd,
        builder_fee_fills: item.builder_fee_fills,
      }))
    : undefined

  const compactTraderRows = Array.isArray(response.top_traders_by_volume)
    ? response.top_traders_by_volume.map((item: Record<string, any>) => ({
        rank: item.rank,
        user: item.user,
        user_short: item.user_short,
        volume_usd: item.volume_usd,
        fill_count: item.fill_count,
        realized_pnl: item.realized_pnl,
      }))
    : undefined

  const compactPnlRows = (rows: unknown) =>
    Array.isArray(rows)
      ? rows.map((item: Record<string, any>) => ({
          rank: item.rank,
          user: item.user,
          user_short: item.user_short,
          realized_pnl: item.realized_pnl,
          volume_usd: item.volume_usd,
        }))
      : undefined

  if (responseFormat === 'full') {
    return response
  }

  if (responseFormat === 'summary') {
    return {
      ...internalFields,
      ...(compactOverview ? { overview: compactOverview } : {}),
      ...(compactLiquidations ? { liquidations: compactLiquidations } : {}),
      ...(compactVolumeRows?.[0] ? { top_coin: compactVolumeRows[0] } : {}),
      ...(compactTraderRows?.[0] ? { top_trader: compactTraderRows[0] } : {}),
    }
  }

  return {
    ...internalFields,
    ...(compactOverview ? { overview: compactOverview } : {}),
    ...(compactLiquidations ? { liquidations: compactLiquidations } : {}),
    ...(compactVolumeRows ? { volume_by_coin: compactVolumeRows } : {}),
    ...(compactTraderRows ? { top_traders_by_volume: compactTraderRows } : {}),
    ...(compactPnlRows(response.top_pnl_winners) ? { top_pnl_winners: compactPnlRows(response.top_pnl_winners) } : {}),
    ...(compactPnlRows(response.top_pnl_losers) ? { top_pnl_losers: compactPnlRows(response.top_pnl_losers) } : {}),
  }
}

function decorateHyperliquidAnalyticsPresentation(response: Record<string, any>) {
  const tables = []

  if (Array.isArray(response.volume_by_coin)) {
    tables.push(
      buildTableDescriptor({
        id: 'volume_by_coin',
        dataKey: 'volume_by_coin',
        rowCount: response.volume_by_coin.length,
        title: 'Volume by coin',
        subtitle: 'Ranked by single-sided market USD volume (crossed=true)',
        keyField: 'coin',
        defaultSort: { key: 'rank', direction: 'asc' },
        dense: true,
        columns: [
          { key: 'rank', label: 'Rank', kind: 'rank', format: 'integer', align: 'right' },
          { key: 'coin', label: 'Coin', kind: 'dimension' },
          { key: 'volume_usd', label: 'Volume', kind: 'metric', format: 'currency_usd', unit: 'USD', align: 'right' },
          { key: 'fill_count', label: 'Fills', kind: 'metric', format: 'integer', align: 'right' },
          { key: 'unique_traders', label: 'Traders', kind: 'metric', format: 'integer', align: 'right' },
        ],
      }),
    )
  }

  if (Array.isArray(response.top_traders_by_volume)) {
    tables.push(
      buildTableDescriptor({
        id: 'top_traders_by_volume',
        dataKey: 'top_traders_by_volume',
        rowCount: response.top_traders_by_volume.length,
        title: 'Top traders by volume',
        subtitle: 'Ranked by per-trader fill notional USD volume',
        keyField: 'user',
        defaultSort: { key: 'rank', direction: 'asc' },
        dense: true,
        columns: [
          { key: 'rank', label: 'Rank', kind: 'rank', format: 'integer', align: 'right' },
          { key: 'user_short', label: 'Trader', kind: 'dimension' },
          { key: 'volume_usd', label: 'Volume', kind: 'metric', format: 'currency_usd', unit: 'USD', align: 'right' },
          { key: 'fill_count', label: 'Fills', kind: 'metric', format: 'integer', align: 'right' },
          {
            key: 'realized_pnl',
            label: 'Realized PnL',
            kind: 'metric',
            format: 'currency_usd',
            unit: 'USD',
            align: 'right',
          },
        ],
      }),
    )
  }

  if (Array.isArray(response.top_pnl_winners)) {
    tables.push(
      buildTableDescriptor({
        id: 'top_pnl_winners',
        dataKey: 'top_pnl_winners',
        rowCount: response.top_pnl_winners.length,
        title: 'Top PnL winners',
        subtitle: 'Highest realized PnL over the selected window',
        keyField: 'user',
        defaultSort: { key: 'rank', direction: 'asc' },
        dense: true,
        columns: [
          { key: 'rank', label: 'Rank', kind: 'rank', format: 'integer', align: 'right' },
          { key: 'user_short', label: 'Trader', kind: 'dimension' },
          {
            key: 'realized_pnl',
            label: 'Realized PnL',
            kind: 'metric',
            format: 'currency_usd',
            unit: 'USD',
            align: 'right',
          },
          { key: 'volume_usd', label: 'Volume', kind: 'metric', format: 'currency_usd', unit: 'USD', align: 'right' },
        ],
      }),
    )
  }

  if (Array.isArray(response.top_pnl_losers)) {
    tables.push(
      buildTableDescriptor({
        id: 'top_pnl_losers',
        dataKey: 'top_pnl_losers',
        rowCount: response.top_pnl_losers.length,
        title: 'Top PnL losers',
        subtitle: 'Lowest realized PnL over the selected window',
        keyField: 'user',
        defaultSort: { key: 'rank', direction: 'asc' },
        dense: true,
        columns: [
          { key: 'rank', label: 'Rank', kind: 'rank', format: 'integer', align: 'right' },
          { key: 'user_short', label: 'Trader', kind: 'dimension' },
          {
            key: 'realized_pnl',
            label: 'Realized PnL',
            kind: 'metric',
            format: 'currency_usd',
            unit: 'USD',
            align: 'right',
          },
          { key: 'volume_usd', label: 'Volume', kind: 'metric', format: 'currency_usd', unit: 'USD', align: 'right' },
        ],
      }),
    )
  }

  const ui = buildPortalUi({
    version: 'portal_ui_v1',
    layout: 'dashboard',
    density: 'compact',
    design_intent: 'analytics_dashboard',
    headline: {
      title: 'Hyperliquid analytics',
      subtitle: 'Cards for the market snapshot plus ranked sections for coins, traders, and realized PnL.',
    },
    metric_cards: [
      buildMetricCard({
        id: 'total-fills',
        label: 'Fills',
        value_path: 'overview.total_fills',
        format: 'integer',
        emphasis: 'primary',
      }),
      buildMetricCard({
        id: 'unique-traders',
        label: 'Unique traders',
        value_path: 'overview.unique_traders',
        format: 'integer',
      }),
      buildMetricCard({
        id: 'total-volume',
        label: 'Market volume',
        value_path: 'overview.total_volume_usd',
        format: 'currency_usd',
        unit: 'USD',
      }),
    ],
    panels: [
      ...(Array.isArray(response.volume_by_coin)
        ? [
            buildRankedBarsPanel({
              id: 'coin-volume-bars',
              kind: 'ranked_bars_panel',
              title: 'Volume by coin',
              subtitle: 'Horizontal ranking by single-sided market USD volume.',
              data_key: 'volume_by_coin',
              category_key: 'coin',
              value_key: 'volume_usd',
              rank_key: 'rank',
              value_format: 'currency_usd',
              unit: 'USD',
              emphasis: 'primary',
            }),
          ]
        : []),
      ...(Array.isArray(response.top_traders_by_volume)
        ? [
            buildRankedBarsPanel({
              id: 'trader-volume-bars',
              kind: 'ranked_bars_panel',
              title: 'Top traders by volume',
              subtitle: 'Traders ranked by notional USD volume.',
              data_key: 'top_traders_by_volume',
              category_key: 'user_short',
              value_key: 'volume_usd',
              rank_key: 'rank',
              value_format: 'currency_usd',
              unit: 'USD',
            }),
          ]
        : []),
      ...tables.map((table) =>
        buildTablePanel({
          id: `${table.id}-panel`,
          kind: 'table_panel',
          title: table.title ?? table.id,
          subtitle: table.subtitle,
          table_id: table.id,
        }),
      ),
    ],
    follow_up_actions: [
      { label: 'Show ranked rows', intent: 'show_raw', target: 'volume_by_coin' },
      { label: 'Drill into trader rankings', intent: 'drilldown', target: 'top_traders_by_volume' },
    ],
  })

  return {
    response: {
      ...response,
      ...(tables.length > 0 ? { tables } : {}),
    },
    ui,
  }
}

export function registerHyperliquidAnalyticsTool(server: McpServer) {
  registerPortalTool(
    server,
    'portal_hyperliquid_get_analytics',
    buildToolDescription('portal_hyperliquid_get_analytics'),
    {
      network: z
        .string()
        .optional()
        .default('hyperliquid-fills')
        .describe("Network name (default: 'hyperliquid-fills')"),
      timeframe: z.string().optional().default('1h').describe("Time range: '1h', '6h', '24h'. Default: '1h'"),
      mode: z
        .enum(['fast', 'deep'])
        .optional()
        .default('deep')
        .describe(
          'Execution depth. Defaults to complete requested-window analysis; the optional fast value is only for explicitly bounded previews.',
        ),
      from_timestamp: z
        .union([z.string(), z.number()])
        .optional()
        .describe(
          'Starting timestamp. Accepts Unix seconds, Unix milliseconds, ISO datetime, or relative input like "6h ago".',
        ),
      to_timestamp: z
        .union([z.string(), z.number()])
        .optional()
        .describe(
          'Ending timestamp. Accepts Unix seconds, Unix milliseconds, ISO datetime, or relative input like "now".',
        ),
      coin: z.array(z.string()).optional().describe('Filter by asset symbols (e.g., ["BTC", "ETH"])'),
      response_format: z
        .enum(['full', 'compact', 'summary'])
        .optional()
        .default('compact')
        .describe(
          "Response format: 'summary' (smallest snapshot), 'compact' (chat-sized ranked sections, default), 'full' (complete analytics).",
        ),
      section_limit: z
        .number()
        .optional()
        .default(DEFAULT_ANALYTICS_SECTION_LIMIT)
        .describe(`Per-section page size for ranked sections. Default: ${DEFAULT_ANALYTICS_SECTION_LIMIT}`),
      cursor: z.string().optional().describe('Continuation cursor for ranked analytics sections'),
    },
    async ({
      network,
      timeframe,
      mode,
      from_timestamp,
      to_timestamp,
      coin,
      response_format,
      section_limit,
      cursor,
    }) => {
      const queryStartTime = Date.now()
      const paginationCursor = cursor
        ? decodeCursor<HyperliquidAnalyticsCursor>(cursor, 'portal_hyperliquid_get_analytics')
        : undefined
      const requestedDataset = network ? await resolveDataset(network) : undefined
      let dataset = paginationCursor?.dataset ?? requestedDataset ?? 'hyperliquid-fills'
      assertHyperliquidDataset('portal_hyperliquid_get_analytics', dataset, 'hyperliquidFills')
      if (paginationCursor && requestedDataset && paginationCursor.dataset !== requestedDataset) {
        throw new ActionableError(
          'This cursor belongs to a different dataset.',
          [
            'Reuse the cursor with the same dataset as the previous response.',
            'Omit cursor to start a fresh Hyperliquid analytics query.',
          ],
          {
            cursor_dataset: paginationCursor.dataset,
            requested_dataset: requestedDataset,
          },
        )
      }
      if (paginationCursor) {
        timeframe = paginationCursor.request.timeframe ?? timeframe
        mode = paginationCursor.request.mode
        coin = paginationCursor.request.coin
        response_format = paginationCursor.request.response_format
        section_limit = paginationCursor.request.section_limit ?? section_limit
        from_timestamp = paginationCursor.request.from_timestamp
        to_timestamp = paginationCursor.request.to_timestamp
      }

      const freshResolvedWindow = paginationCursor
        ? undefined
        : await resolveTimeframeOrBlocks({
            dataset,
            timeframe: from_timestamp === undefined && to_timestamp === undefined ? timeframe : undefined,
            from_timestamp: from_timestamp as TimestampInput | undefined,
            to_timestamp: to_timestamp as TimestampInput | undefined,
          })
      const resolvedWindow = paginationCursor
        ? {
            range_kind: paginationCursor.request.range_kind,
            ...(paginationCursor.request.from_lookup ? { from_lookup: paginationCursor.request.from_lookup } : {}),
            ...(paginationCursor.request.to_lookup ? { to_lookup: paginationCursor.request.to_lookup } : {}),
            ...(paginationCursor.request.estimated_timeframe
              ? { estimated_timeframe: paginationCursor.request.estimated_timeframe }
              : {}),
          }
        : freshResolvedWindow!
      const fromBlock = paginationCursor?.request.window_from_block ?? freshResolvedWindow!.from_block

      const { validatedToBlock: endBlock, head } = await validateBlockRange(
        dataset,
        fromBlock,
        paginationCursor?.request.window_to_block ?? freshResolvedWindow?.to_block ?? Number.MAX_SAFE_INTEGER,
        false,
      )

      const fillFilter: Record<string, unknown> = {}
      if (coin) fillFilter.coin = coin

      const requestedBlockRange = endBlock - fromBlock + 1
      const maxAnalyticsBlocks =
        mode === 'deep'
          ? MAX_ANALYTICS_BLOCKS
          : requestedBlockRange <= FAST_MODE_COMPLETE_WINDOW_BLOCKS
            ? requestedBlockRange
            : FAST_MODE_MAX_ANALYTICS_BLOCKS
      const effectiveFrom = requestedBlockRange > maxAnalyticsBlocks ? endBlock - maxAnalyticsBlocks + 1 : fromBlock
      const cacheKey = `${dataset}:${fromBlock}:${endBlock}:${mode}:${timeframe ?? ''}:${String(from_timestamp ?? '')}:${String(to_timestamp ?? '')}:${(coin || []).join(',')}:${response_format}:${section_limit ?? ''}`
      const cached = !cursor ? getCachedHyperliquidAnalyticsResult(cacheKey) : undefined

      if (cached) {
        const cachedResponse = JSON.parse(JSON.stringify(cached.response)) as Record<string, any>
        cachedResponse._cache = {
          hit: true,
          age_ms: Date.now() - cached.cachedAt,
        }
        const formattedCachedResponse = formatHyperliquidAnalyticsResponse(
          cachedResponse,
          response_format as ResponseFormat,
        )
        const presentation = decorateHyperliquidAnalyticsPresentation(formattedCachedResponse)
        return formatResult(presentation.response, cached.summary, {
          toolName: 'portal_hyperliquid_get_analytics',
          notices: cached.notices,
          ordering: {
            kind: 'sections',
            volume_by_coin: { order: 'rank_ascending', sorted_by: 'volume_usd', direction: 'desc' },
            top_traders_by_volume: { order: 'rank_ascending', sorted_by: 'volume_usd', direction: 'desc' },
            top_pnl_winners: { order: 'rank_ascending', sorted_by: 'realized_pnl', direction: 'desc' },
            top_pnl_losers: { order: 'rank_ascending', sorted_by: 'realized_pnl', direction: 'asc' },
          },
          pagination: cachedResponse._pagination,
          freshness: buildQueryFreshness({
            finality: 'latest',
            headBlockNumber: head.number,
            windowToBlock: endBlock,
            resolvedWindow,
          }),
          coverage: buildAnalysisCoverage({
            windowFromBlock: fromBlock,
            windowToBlock: endBlock,
            analyzedFromBlock: cached.fromBlock,
            analyzedToBlock: endBlock,
            hasMore: Boolean(cachedResponse._pagination?.has_more),
          }),
          execution: buildExecutionMetadata({
            mode,
            response_format,
            from_block: cached.fromBlock,
            to_block: endBlock,
            range_kind: resolvedWindow.range_kind,
            notes: ['Served from the short-lived Hyperliquid analytics cache.'],
          }),
          ui: presentation.ui,
          llm: {
            answer_sequence: [
              'overview',
              'liquidations',
              'volume_by_coin',
              'top_traders_by_volume',
              'top_pnl_winners',
              'top_pnl_losers',
            ],
            parser_notes: [
              'overview is the market snapshot; the ranked sections underneath are already ordered so the first row is the leader for that ranking.',
              'Use volume_by_coin for market structure, top_traders_by_volume for concentration, and the PnL sections for realized winner or loser context.',
            ],
          },
          metadata: {
            dataset: cached.dataset,
            from_block: cached.fromBlock,
            to_block: cached.toBlock,
            query_start_time: queryStartTime,
          },
        })
      }

      const loadFreshAnalytics = async () => {
        // Single-pass aggregation, in a shape a unit test can drive directly.
        const totals = createFillAccumulator()
        const { traders, allCoins, dirCounts, coinData, traderData } = totals
        const windowFromTs =
          resolvedWindow.range_kind === 'timestamp_range' ? resolvedWindow.from_lookup?.timestamp : undefined
        const windowToTs =
          resolvedWindow.range_kind === 'timestamp_range' ? resolvedWindow.to_lookup?.timestamp : undefined

        const { chunksFetched, chunkSizeReduced } = await visitHyperliquidFillBlocks({
          dataset,
          fromBlock: effectiveFrom,
          toBlock: endBlock,
          fillFilter,
          fillFields: {
            user: true,
            coin: true,
            px: true,
            sz: true,
            dir: true,
            time: true,
            crossed: true,
            fee: true,
            feeToken: true,
            builderFee: true,
            closedPnl: true,
          },
          initialChunkSize: Math.min(
            maxAnalyticsBlocks,
            mode === 'deep'
              ? HYPERLIQUID_ANALYTICS_DEEP_INITIAL_CHUNK_SIZE
              : HYPERLIQUID_ANALYTICS_FAST_INITIAL_CHUNK_SIZE,
          ),
          maxBytes: 150 * 1024 * 1024,
          concurrency: 2,
          onBlock: (block) => {
            const fills = block.fills || []
            for (let index = 0; index < fills.length; index += 1) {
              const fill = fills[index]
              if (
                (windowFromTs !== undefined || windowToTs !== undefined) &&
                fill.time !== undefined &&
                fill.time !== null
              ) {
                const fillSeconds = toSeconds(Number(fill.time))
                if (Number.isFinite(fillSeconds) && fillSeconds > 0) {
                  if (windowFromTs !== undefined && fillSeconds < windowFromTs) continue
                  if (windowToTs !== undefined && fillSeconds > windowToTs) continue
                }
              }
              accumulateFill(totals, fill)
            }
          },
        })

        const { totalFills, totalVolume, marketVolume, takerFills, unknownCrossedFills, totalPnl } = totals
        const crossedAvailable = unknownCrossedFills === 0
        const fees = summarizeHyperliquidFees(totals.fees)
        const builderFees = summarizeHyperliquidBuilderFees(totals.builderFees)

        if (totalFills === 0) {
          throw new Error('No Hyperliquid fills found for the specified filters')
        }

        const shareDenominator = crossedAvailable ? marketVolume : totalVolume
        const volumeByCoin = Array.from(coinData.entries())
          .map(([c, d]) => {
            const coinFees = summarizeHyperliquidFees(d.fees)
            const coinBuilderFees = summarizeHyperliquidBuilderFees(d.builderFees)
            const coinCrossedAvailable = d.unknownCrossedFills === 0
            const coinBias = computeTakerOpeningBias(
              d.takerOpenLongVolume,
              d.takerOpenShortVolume,
              coinCrossedAvailable,
            )
            return {
              _sortVolume: coinCrossedAvailable ? d.exactMarketVolume : d.exactVolume,
              coin: c,
              fill_count: d.fills,
              matched_trades: coinCrossedAvailable ? d.takerFills : null,
              volume_usd: coinCrossedAvailable ? exactToRoundedUsd(d.exactMarketVolume) : null,
              fill_notional_usd: exactToRoundedUsd(d.exactVolume),
              unique_traders: d.traders.size,
              realized_pnl: exactToRoundedUsd(d.exactPnl),
              fees_usd: coinFees.total_fees_usd,
              fees_status: coinFees.fees_status,
              fees_by_token: coinFees.fees_by_token,
              unknown_fee_token_fills: coinFees.unknown_fee_token_fills,
              invalid_fee_fills: coinFees.invalid_fee_fills,
              ...coinBuilderFees,
              long_short_ratio: coinBias.ratio,
              long_short_label: coinBias.label,
              long_short_basis: coinBias.basis,
              open_fill_count_ratio: d.shorts > 0 ? parseFloat((d.longs / d.shorts).toFixed(3)) : null,
              liquidation_count: d.liquidations,
              liquidation_volume_usd: null,
            }
          })
          .sort((a, b) => compareExactDecimals(b._sortVolume, a._sortVolume) || compareStrings(a.coin, b.coin))
          .map(({ _sortVolume: _, ...item }, i) => {
            const basisVolume = item.volume_usd ?? item.fill_notional_usd
            return {
              rank: i + 1,
              ...item,
              volume_formatted: item.volume_usd === null ? 'Unavailable' : formatUSD(item.volume_usd),
              fill_notional_formatted: formatUSD(item.fill_notional_usd),
              market_share: shareDenominator > 0 ? formatPct((basisVolume / shareDenominator) * 100) : '0.0%',
              pnl_formatted: (item.realized_pnl >= 0 ? '+' : '') + formatUSD(item.realized_pnl),
            }
          })

        const topTraders = Array.from(traderData.entries())
          .sort((a, b) => compareExactDecimals(b[1].exactVolume, a[1].exactVolume) || compareStrings(a[0], b[0]))
          .map(([user, d], i) => {
            const volume_usd = exactToRoundedUsd(d.exactVolume)
            const realized_pnl = exactToRoundedUsd(d.exactPnl)
            return {
              rank: i + 1,
              user,
              fill_count: d.fills,
              volume_usd,
              realized_pnl,
              coins_traded: d.coins.size,
              user_short: shortenAddress(user),
              volume_formatted: formatUSD(volume_usd),
              pnl_formatted: (realized_pnl >= 0 ? '+' : '') + formatUSD(realized_pnl),
            }
          })

        const topWinners = Array.from(traderData.entries())
          .filter(([, trader]) => trader.exactPnl.coefficient > 0n)
          .sort((a, b) => compareExactDecimals(b[1].exactPnl, a[1].exactPnl) || compareStrings(a[0], b[0]))
          .map(([user, d], i) => {
            const realized_pnl = exactToRoundedUsd(d.exactPnl)
            const volume_usd = exactToRoundedUsd(d.exactVolume)
            return {
              rank: i + 1,
              user,
              realized_pnl,
              volume_usd,
              user_short: shortenAddress(user),
              pnl_formatted: '+' + formatUSD(realized_pnl),
            }
          })

        const topLosers = Array.from(traderData.entries())
          .filter(([, trader]) => trader.exactPnl.coefficient < 0n)
          .sort((a, b) => compareExactDecimals(a[1].exactPnl, b[1].exactPnl) || compareStrings(a[0], b[0]))
          .map(([user, d], i) => {
            const realized_pnl = exactToRoundedUsd(d.exactPnl)
            const volume_usd = exactToRoundedUsd(d.exactVolume)
            return {
              rank: i + 1,
              user,
              realized_pnl,
              volume_usd,
              user_short: shortenAddress(user),
              pnl_formatted: formatUSD(realized_pnl),
            }
          })

        const volumePageSize = Math.min(section_limit ?? MAX_VOLUME_COINS, MAX_VOLUME_COINS)
        const traderPageSize = Math.min(section_limit ?? MAX_TOP_TRADERS, MAX_TOP_TRADERS)
        const pnlPageSize = Math.min(section_limit ?? MAX_TOP_PNL, MAX_TOP_PNL)
        const offsets = paginationCursor?.offsets ?? {
          volume_by_coin: 0,
          top_traders_by_volume: 0,
          top_pnl_winners: 0,
          top_pnl_losers: 0,
        }
        const volumePage = paginateSection(volumeByCoin, offsets.volume_by_coin, volumePageSize)
        const traderPage = paginateSection(topTraders, offsets.top_traders_by_volume, traderPageSize)
        const winnerPage = paginateSection(topWinners, offsets.top_pnl_winners, pnlPageSize)
        const loserPage = paginateSection(topLosers, offsets.top_pnl_losers, pnlPageSize)
        const hasMoreSections = volumePage.hasMore || traderPage.hasMore || winnerPage.hasMore || loserPage.hasMore
        const nextCursor = hasMoreSections
          ? encodeCursor({
              tool: 'portal_hyperliquid_get_analytics',
              dataset,
              request: {
                timeframe,
                mode,
                ...(coin ? { coin } : {}),
                response_format: response_format as ResponseFormat,
                ...(section_limit !== undefined ? { section_limit } : {}),
                window_from_block: fromBlock,
                window_to_block: endBlock,
                range_kind: resolvedWindow.range_kind,
                ...(from_timestamp !== undefined ? { from_timestamp: from_timestamp as TimestampInput } : {}),
                ...(to_timestamp !== undefined ? { to_timestamp: to_timestamp as TimestampInput } : {}),
                ...(resolvedWindow.from_lookup ? { from_lookup: resolvedWindow.from_lookup } : {}),
                ...(resolvedWindow.to_lookup ? { to_lookup: resolvedWindow.to_lookup } : {}),
                ...(resolvedWindow.estimated_timeframe
                  ? { estimated_timeframe: resolvedWindow.estimated_timeframe }
                  : {}),
              },
              offsets: {
                volume_by_coin: volumePage.nextOffset,
                top_traders_by_volume: traderPage.nextOffset,
                top_pnl_winners: winnerPage.nextOffset,
                top_pnl_losers: loserPage.nextOffset,
              },
            } satisfies HyperliquidAnalyticsCursor)
          : undefined

        const openLongs = dirCounts['Open Long'] || 0
        const openShorts = dirCounts['Open Short'] || 0
        const openFillCountRatio = openShorts > 0 ? parseFloat((openLongs / openShorts).toFixed(3)) : null
        const openingBias = computeTakerOpeningBias(
          totals.takerOpenLongVolume,
          totals.takerOpenShortVolume,
          crossedAvailable,
        )

        const response: any = {
          overview: {
            mode,
            total_fills: totalFills,
            total_fills_formatted: formatNumber(totalFills),
            matched_trades: crossedAvailable ? takerFills : null,
            unique_traders: traders.size,
            unique_traders_formatted: formatNumber(traders.size),
            unique_coins: allCoins.size,
            total_volume_usd: crossedAvailable ? parseFloat(marketVolume.toFixed(2)) : null,
            total_volume_formatted: crossedAvailable ? formatUSD(marketVolume) : 'Unavailable',
            volume_basis: crossedAvailable ? 'single_sided_taker' : 'unavailable_missing_crossed',
            total_fill_notional_usd: parseFloat(totalVolume.toFixed(2)),
            total_fill_notional_formatted: formatUSD(totalVolume),
            ...fees,
            total_fees_formatted: fees.total_fees_usd === null ? 'Unavailable' : formatUSD(fees.total_fees_usd),
            ...builderFees,
            builder_fees_formatted:
              builderFees.builder_fees_usd === null ? 'Unavailable' : formatUSD(builderFees.builder_fees_usd),
            total_realized_pnl: parseFloat(totalPnl.toFixed(2)),
            total_pnl_formatted: (totalPnl >= 0 ? '+' : '') + formatUSD(totalPnl),
            long_short_ratio: openingBias.ratio,
            long_short_label: openingBias.label,
            long_short_basis: openingBias.basis,
            open_fill_count_ratio: openFillCountRatio,
            direction_breakdown: dirCounts,
          },
          percentiles: {
            coin_volume_usd: buildPercentileSummary(
              volumeByCoin.map((item) => item.volume_usd ?? item.fill_notional_usd),
            ),
            trader_volume_usd: buildPercentileSummary(topTraders.map((item) => item.volume_usd)),
            trader_realized_pnl_usd: buildPercentileSummary(Array.from(traderData.values()).map((item) => item.pnl)),
          },
          liquidations: {
            status: 'unavailable',
            reason: LIQUIDATION_NOTICE,
            count: null,
            count_formatted: 'Unavailable',
            volume_usd: null,
            volume_formatted: 'Unavailable',
            percentage_of_fills: null,
          },
          volume_by_coin: volumePage.pageItems,
          top_traders_by_volume: traderPage.pageItems,
          top_pnl_winners: winnerPage.pageItems,
          top_pnl_losers: loserPage.pageItems,
        }

        const notices = [
          LIQUIDATION_NOTICE,
          crossedAvailable ? MARKET_VOLUME_NOTICE : MISSING_CROSSED_VOLUME_NOTICE,
          LONG_SHORT_NOTICE,
          ...(fees.fees_status === 'unavailable' || builderFees.builder_fees_status === 'unavailable'
            ? [HYPERLIQUID_FEE_NOTICE]
            : []),
          ...(resolvedWindow.range_kind === 'timestamp_range' ? [TIMESTAMP_INCLUSIVE_NOTICE] : []),
          ...getTimestampWindowNotices(resolvedWindow),
          ...(effectiveFrom > fromBlock
            ? [
                `Analyzed the most recent ${maxAnalyticsBlocks.toLocaleString()} blocks because the requested window exceeds the current Hyperliquid analytics scan budget.`,
              ]
            : []),
        ]
        if (chunksFetched > 1) response._chunks_fetched = chunksFetched
        if (chunkSizeReduced) response._chunk_size_reduced = true
        response._pagination = {
          ...buildPaginationInfo(
            Math.max(volumePageSize, traderPageSize, pnlPageSize),
            (response.volume_by_coin?.length ?? 0) +
              (response.top_traders_by_volume?.length ?? 0) +
              (response.top_pnl_winners?.length ?? 0) +
              (response.top_pnl_losers?.length ?? 0),
            nextCursor,
          ),
          sections: {
            volume_by_coin: { returned: response.volume_by_coin.length, has_more: volumePage.hasMore },
            top_traders_by_volume: { returned: response.top_traders_by_volume.length, has_more: traderPage.hasMore },
            top_pnl_winners: { returned: response.top_pnl_winners.length, has_more: winnerPage.hasMore },
            top_pnl_losers: { returned: response.top_pnl_losers.length, has_more: loserPage.hasMore },
          },
        }

        const formattedResponse = formatHyperliquidAnalyticsResponse(response, response_format as ResponseFormat)
        const volumeHeadline = crossedAvailable
          ? `${totalFills.toLocaleString()} fills (${takerFills.toLocaleString()} trades), ${traders.size} traders, $${marketVolume.toLocaleString(undefined, { maximumFractionDigits: 0 })} market volume`
          : `${totalFills.toLocaleString()} fills, ${traders.size} traders, $${totalVolume.toLocaleString(undefined, { maximumFractionDigits: 0 })} fill notional`
        const summary = `Hyperliquid analytics${coin ? ` for ${coin.join(', ')}` : ''}: ${volumeHeadline}`
        if (!cursor) {
          setCachedHyperliquidAnalyticsResult(cacheKey, {
            response: JSON.parse(JSON.stringify(response)) as Record<string, any>,
            summary,
            notices,
            dataset,
            fromBlock: effectiveFrom,
            toBlock: endBlock,
          })
        }

        return {
          formattedResponse,
          response,
          summary,
          shortSummary: `Hyperliquid summary: ${volumeHeadline}`,
          notices,
          effectiveFrom,
          hasMoreSections,
        }
      }

      const requestSignal = getPortalRequestSignal()
      const pendingEntry = !cursor ? pendingHyperliquidAnalyticsResults.get(cacheKey) : undefined
      let freshAnalytics: Awaited<ReturnType<typeof loadFreshAnalytics>>
      if (!cursor) {
        const analyticsWork = pendingEntry?.work ?? runAsSharedPortalWork(loadFreshAnalytics)
        if (!pendingEntry) {
          pendingHyperliquidAnalyticsResults.set(cacheKey, { work: analyticsWork })
          const clearPending = () => {
            if (pendingHyperliquidAnalyticsResults.get(cacheKey)?.work === analyticsWork) {
              pendingHyperliquidAnalyticsResults.delete(cacheKey)
            }
          }
          analyticsWork.promise.then(clearPending, clearPending)
        }
        freshAnalytics = await waitForSharedPortalWork(analyticsWork, requestSignal)
      } else {
        freshAnalytics = await loadFreshAnalytics()
      }

      return formatResult(
        decorateHyperliquidAnalyticsPresentation(freshAnalytics.formattedResponse).response,
        response_format === 'summary' ? freshAnalytics.shortSummary : freshAnalytics.summary,
        {
          toolName: 'portal_hyperliquid_get_analytics',
          notices: freshAnalytics.notices,
          pagination: freshAnalytics.response._pagination,
          ordering: {
            kind: 'sections',
            volume_by_coin: { order: 'rank_ascending', sorted_by: 'volume_usd', direction: 'desc' },
            top_traders_by_volume: { order: 'rank_ascending', sorted_by: 'volume_usd', direction: 'desc' },
            top_pnl_winners: { order: 'rank_ascending', sorted_by: 'realized_pnl', direction: 'desc' },
            top_pnl_losers: { order: 'rank_ascending', sorted_by: 'realized_pnl', direction: 'asc' },
          },
          freshness: buildQueryFreshness({
            finality: 'latest',
            headBlockNumber: head.number,
            windowToBlock: endBlock,
            resolvedWindow,
          }),
          coverage: buildAnalysisCoverage({
            windowFromBlock: fromBlock,
            windowToBlock: endBlock,
            analyzedFromBlock: freshAnalytics.effectiveFrom,
            analyzedToBlock: endBlock,
            hasMore: freshAnalytics.hasMoreSections,
          }),
          execution: buildExecutionMetadata({
            mode,
            response_format,
            from_block: freshAnalytics.effectiveFrom,
            to_block: endBlock,
            range_kind: resolvedWindow.range_kind,
            notes: [
              coin?.length ? `Coin filter active for ${coin.join(', ')}.` : 'Network-wide Hyperliquid fill analytics.',
            ],
          }),
          ui: decorateHyperliquidAnalyticsPresentation(freshAnalytics.formattedResponse).ui,
          llm: {
            answer_sequence: [
              'overview',
              'liquidations',
              'volume_by_coin',
              'top_traders_by_volume',
              'top_pnl_winners',
              'top_pnl_losers',
            ],
            parser_notes: [
              'overview is the market snapshot; the ranked sections underneath are already ordered so the first row is the leader for that ranking.',
              'Use volume_by_coin for market structure, top_traders_by_volume for concentration, and the PnL sections for realized winner or loser context.',
            ],
          },
          metadata: {
            dataset,
            from_block: freshAnalytics.effectiveFrom,
            to_block: endBlock,
            query_start_time: queryStartTime,
          },
        },
      )
    },
  )
}
