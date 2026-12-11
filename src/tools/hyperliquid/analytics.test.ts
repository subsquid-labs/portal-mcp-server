import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'

import { clearDatasetCaches } from '../../cache/datasets.js'
import { summarizeHyperliquidFees } from '../../helpers/hyperliquid-fees.js'
import { clearTimeframeCaches } from '../../helpers/timeframe.js'
import { accumulateFill, createFillAccumulator, registerHyperliquidAnalyticsTool } from './analytics.js'

const fill = (over: Record<string, unknown> = {}) => ({
  user: '0xaaaa000000000000000000000000000000000001',
  coin: 'BTC',
  px: '100',
  sz: '2',
  dir: 'Open Long',
  crossed: true,
  fee: '0.5',
  feeToken: 'USDC',
  builderFee: null,
  closedPnl: '0',
  ...over,
})

test('a maker rebate lowers the fee total instead of raising it', () => {
  const totals = createFillAccumulator()
  accumulateFill(totals, fill({ fee: '0.95' }))
  accumulateFill(totals, fill({ fee: '-1.9' }))
  accumulateFill(totals, fill({ fee: '3' }))

  assert.equal(summarizeHyperliquidFees(totals.fees).total_fees_usd, 2.05)
  assert.equal(summarizeHyperliquidFees(totals.coinData.get('BTC')!.fees).total_fees_usd, 2.05)
})

test('a market that only paid rebates reports a negative fee total', () => {
  const totals = createFillAccumulator()
  accumulateFill(totals, fill({ fee: '-0.4' }))
  accumulateFill(totals, fill({ fee: '-0.6' }))

  assert.equal(summarizeHyperliquidFees(totals.fees).total_fees_usd, -1)
  assert.equal(summarizeHyperliquidFees(totals.fees).fees_status, 'available')
})

test('fees in different tokens cannot be added to a USD total', () => {
  const totals = createFillAccumulator()
  accumulateFill(totals, fill({ fee: '2', feeToken: 'USDC' }))
  accumulateFill(totals, fill({ fee: '-0.25', feeToken: 'HYPE' }))
  accumulateFill(totals, fill({ coin: 'ETH', fee: '1.5', feeToken: 'USDC' }))

  assert.equal(summarizeHyperliquidFees(totals.fees).total_fees_usd, null)
  assert.equal(summarizeHyperliquidFees(totals.coinData.get('BTC')!.fees).total_fees_usd, null)
  assert.equal(summarizeHyperliquidFees(totals.coinData.get('ETH')!.fees).total_fees_usd, 1.5)
})

for (const feeToken of [undefined, null, true, {}, '', ' ', 'usdc']) {
  test(`an unverified fee token ${JSON.stringify(feeToken)} cannot imply a USD fee`, () => {
    const totals = createFillAccumulator()
    accumulateFill(totals, fill({ feeToken }))
    assert.equal(summarizeHyperliquidFees(totals.fees).total_fees_usd, null)
    assert.equal(summarizeHyperliquidFees(totals.coinData.get('BTC')!.fees).total_fees_usd, null)
  })
}

for (const fee of [undefined, null, true, {}, '', 'not a number', 'Infinity']) {
  test(`an invalid fee ${JSON.stringify(fee)} cannot imply a known zero`, () => {
    const totals = createFillAccumulator()
    accumulateFill(totals, fill({ fee }))
    assert.equal(summarizeHyperliquidFees(totals.fees).total_fees_usd, null)
    assert.equal(summarizeHyperliquidFees(totals.coinData.get('BTC')!.fees).total_fees_usd, null)
  })
}

test('realized PnL keeps its sign too', () => {
  const totals = createFillAccumulator()
  accumulateFill(totals, fill({ closedPnl: '120.5' }))
  accumulateFill(totals, fill({ closedPnl: '-200' }))

  assert.equal(Number(totals.totalPnl.toFixed(2)), -79.5)
})

test('volume, fills, traders and coins deduplicate maker/taker market volume', () => {
  const totals = createFillAccumulator()
  // Matched BTC trade: taker (crossed=true) + maker (crossed=false), each $200 notional
  accumulateFill(totals, fill({ px: '100', sz: '2', crossed: true }))
  accumulateFill(
    totals,
    fill({
      user: '0xcccc000000000000000000000000000000000003',
      px: '100',
      sz: '2',
      dir: 'Open Short',
      crossed: false,
    }),
  )
  accumulateFill(
    totals,
    fill({ user: '0xbbbb000000000000000000000000000000000002', coin: 'ETH', px: '50', sz: '3', crossed: true }),
  )
  accumulateFill(totals, fill({ px: '10', sz: '1', crossed: true }))

  assert.equal(totals.totalFills, 4)
  assert.equal(totals.takerFills, 3)
  assert.equal(totals.makerFills, 1)
  assert.equal(totals.unknownCrossedFills, 0)
  // Single-sided market volume counts taker rows only (200 + 150 + 10 = 360)
  assert.equal(totals.marketVolume, 360)
  // Per-account fill notional sums all rows (200 + 200 + 150 + 10 = 560)
  assert.equal(totals.totalVolume, 560)
  assert.equal(totals.traders.size, 3)
  assert.deepEqual([...totals.allCoins].sort(), ['BTC', 'ETH'])
  assert.equal(totals.coinData.get('BTC')?.fills, 3)
  assert.equal(totals.coinData.get('BTC')?.marketVolume, 210)
  assert.equal(totals.coinData.get('BTC')?.volume, 410)
  assert.equal(totals.coinData.get('ETH')?.marketVolume, 150)
  // Per-trader volume still counts that trader's own maker fill
  assert.equal(totals.traderData.get('0xcccc000000000000000000000000000000000003')?.volume, 200)
  assert.equal(totals.traderData.get('0xbbbb000000000000000000000000000000000002')?.coins.size, 1)
})

test('position flips do not establish liquidations when Portal omits the marker', () => {
  const totals = createFillAccumulator()
  accumulateFill(totals, fill({ dir: 'Long > Short', px: '100', sz: '4' }))
  accumulateFill(totals, fill({ dir: 'Short > Long', px: '100', sz: '1' }))
  accumulateFill(totals, fill({ dir: 'Open Short' }))

  assert.equal(totals.liquidationCount, null)
  assert.equal(totals.liquidationVolume, null)
  assert.equal(totals.dirCounts['Open Short'], 1)
  assert.equal(totals.coinData.get('BTC')?.liquidations, null)
  assert.equal(totals.coinData.get('BTC')?.shorts, 1)
  assert.equal(totals.coinData.get('BTC')?.longs, 0)
})

test('a fill missing its fields is counted, not dropped or turned into NaN', () => {
  const totals = createFillAccumulator()
  accumulateFill(totals, {})

  assert.equal(totals.totalFills, 1)
  assert.equal(totals.totalVolume, 0)
  assert.equal(summarizeHyperliquidFees(totals.fees).total_fees_usd, null)
  assert.equal(totals.traders.size, 0, 'a fill with no user adds no trader')
  assert.deepEqual([...totals.allCoins], ['unknown'])
  assert.equal(totals.dirCounts.Unknown, 1)
})

test('analytics preserves unavailable metrics and caches only the resolved block window', async (t) => {
  type Payload = {
    overview: {
      total_fills: number
      matched_trades: number | null
      total_volume_usd: number | null
      volume_basis: string
      total_fill_notional_usd: number
      total_fees_usd: number | null
      fees_status: string
      fees_by_token: Array<{ fee_token: string; total_fees: string | null }>
      builder_fees_usd: number | null
      builder_fees_status: string
      builder_fee_fills: number
      long_short_ratio: number | null
      long_short_label: string
      long_short_basis: string
      open_fill_count_ratio: number | null
    }
    liquidations: { status?: string; count: number | null; volume_usd: number | null }
    volume_by_coin: Array<{
      coin: string
      volume_usd: number | null
      fill_notional_usd: number
      matched_trades: number | null
      fees_usd: number | null
      fees_status: string
      builder_fees_usd: number | null
      long_short_ratio: number | null
      open_fill_count_ratio: number | null
    }>
    _ui: { metric_cards: Array<{ id: string }> }
    top_pnl_winners: Array<{ realized_pnl: number; pnl_formatted: string }>
    top_pnl_losers: Array<{ realized_pnl: number; pnl_formatted: string }>
    _cache?: { hit: boolean }
    _notices?: string[]
    _freshness: { window_to_block: number }
    _coverage: { analyzed_to_block: number; window_to_block: number }
    _meta: { queried_blocks: string }
  }
  type ToolResult = { structuredContent: Payload }
  let callTool: ((args: Record<string, unknown>) => Promise<ToolResult>) | undefined
  const server = {
    registerTool: (
      _name: string,
      config: { inputSchema: z.ZodType<Record<string, unknown>> },
      handler: (args: Record<string, unknown>, context: unknown) => Promise<ToolResult>,
    ) => {
      callTool = (args) => handler(config.inputSchema.parse(args), {})
    },
  } as unknown as McpServer
  registerHyperliquidAnalyticsTool(server)
  assert.ok(callTool)

  const initialTime = 1_800_000_000_000
  let now = initialTime
  let head = 1_000_000
  let aggregationRequests = 0
  const feeScenarios: Record<string, Record<string, unknown>[]> = {
    FEE_USDC: [fill({ fee: '0.95' }), fill({ fee: '-1.9' }), fill({ fee: '3' })],
    FEE_REBATE: [fill({ fee: '-0.4' }), fill({ fee: '-0.6' })],
    FEE_MIXED: [fill({ fee: '2' }), fill({ fee: '-0.25', feeToken: 'HYPE' }), fill({ coin: 'ETH', fee: '1.5' })],
    FEE_MISSING: [fill({ feeToken: undefined })],
    FEE_INVALID: [fill({ feeToken: true })],
    FEE_BAD_AMOUNT: [fill({ fee: 'not a number' })],
  }
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
    if (url.pathname === '/datasets') {
      return json([{ dataset: 'hyperliquid-fills', aliases: [], metadata: { kind: 'hyperliquidFills' } }])
    }
    if (url.pathname.endsWith('/metadata')) return json({ start_block: 0 })
    if (url.pathname.endsWith('/head') || url.pathname.endsWith('/finalized-head')) return json({ number: head })
    if (url.pathname.includes('/timestamps/')) {
      const timestamp = Number(url.pathname.split('/').at(-2))
      assert.ok(timestamp < 1e12, `expected Unix seconds in /timestamps/, got ${timestamp}`)
      return json({ block_number: timestamp - 1_700_000_000 })
    }
    assert.ok(url.pathname.endsWith('/stream'), `Unexpected request: ${url}`)
    const query = JSON.parse(String(init?.body)) as {
      fromBlock: number
      toBlock: number
      fills?: Array<{ coin?: string[] }>
      fields?: { fill?: { feeToken?: boolean; crossed?: boolean; builderFee?: boolean; time?: boolean } }
    }
    if (query.fills) {
      assert.equal(query.fields?.fill?.feeToken, true, 'fee amounts require their source unit')
      assert.equal(query.fields?.fill?.crossed, true, 'market volume requires the crossed flag')
      assert.equal(query.fields?.fill?.builderFee, true, 'builder fees must be requested separately')
      assert.equal(query.fields?.fill?.time, true, 'fill timestamps must be requested for boundary filtering')
      aggregationRequests += 1
      now += 100
      return json({
        header: { number: query.toBlock, timestamp: 1_700_000_000 + query.toBlock },
        fills:
          feeScenarios[query.fills[0]?.coin?.[0] ?? ''] ??
          (query.fills[0]?.coin?.[0] === 'CLOSE_ONLY'
            ? [fill({ dir: 'Close Long' })]
            : query.fills[0]?.coin?.[0] === 'SHORT_ONLY'
              ? [fill({ dir: 'Open Short' })]
              : query.fills[0]?.coin?.[0] === 'BALANCED'
                ? [fill({ dir: 'Open Long' }), fill({ dir: 'Open Short' })]
                : query.fills[0]?.coin?.[0] === 'MAKER_TAKER_PAIR'
                  ? [
                      // Taker opens long ($300), maker passively opens short (2 x $150)
                      fill({ dir: 'Open Long', px: '100', sz: '3', crossed: true, builderFee: '0.75' }),
                      fill({
                        user: '0xbbbb000000000000000000000000000000000002',
                        dir: 'Open Short',
                        px: '100',
                        sz: '1.5',
                        crossed: false,
                      }),
                      fill({
                        user: '0xcccc000000000000000000000000000000000003',
                        dir: 'Open Short',
                        px: '100',
                        sz: '1.5',
                        crossed: false,
                      }),
                      // Taker opens short ($100), maker passively opens long ($100)
                      fill({
                        user: '0xdddd000000000000000000000000000000000004',
                        dir: 'Open Short',
                        px: '100',
                        sz: '1',
                        crossed: true,
                      }),
                      fill({
                        user: '0xeeee000000000000000000000000000000000005',
                        dir: 'Open Long',
                        px: '100',
                        sz: '1',
                        crossed: false,
                      }),
                    ]
                  : query.fills[0]?.coin?.[0] === 'TIME_FILTER'
                    ? [
                        // Before window start
                        fill({ time: (1_700_000_000 + query.fromBlock - 5) * 1000, px: '100', sz: '9' }),
                        // Inside window
                        fill({ time: (1_700_000_000 + query.fromBlock) * 1000, px: '100', sz: '2' }),
                        // After window end
                        fill({ time: (1_700_000_000 + query.toBlock + 5) * 1000, px: '100', sz: '7' }),
                      ]
                    : [
                        fill({ dir: 'Open Long', closedPnl: '-10' }),
                        fill({
                          user: '0xbbbb000000000000000000000000000000000002',
                          dir: 'Long > Short',
                          closedPnl: '5',
                        }),
                        fill({ user: '0xcccc000000000000000000000000000000000003', dir: 'Buy', closedPnl: '0' }),
                      ]),
      })
    }
    const blocks = Array.from({ length: query.toBlock - query.fromBlock + 1 }, (_, index) => ({
      header: { number: query.fromBlock + index, timestamp: 1_700_000_000 + query.fromBlock + index },
    }))
    return new Response(blocks.map((block) => JSON.stringify(block)).join('\n'))
  })

  const fresh = (await callTool({ timeframe: '1h', response_format: 'full' })).structuredContent
  await t.test('position flips leave liquidation metrics unavailable', () => {
    assert.equal(fresh.liquidations.status, 'unavailable')
    assert.equal(fresh.liquidations.count, null)
    assert.equal(fresh.liquidations.volume_usd, null)
    assert.ok(fresh._notices?.some((notice) => /liquidation/i.test(notice)))
    assert.ok(fresh._ui.metric_cards.every((card) => card.id !== 'liquidations'))
  })
  await t.test('all-long opening fills cannot be described as short-biased', () => {
    assert.equal(fresh.overview.long_short_ratio, null)
    assert.equal(fresh.overview.long_short_label, 'Long-biased')
    assert.equal(fresh.volume_by_coin[0].long_short_ratio, null)
  })

  await t.test('PnL winners and losers contain only traders with the matching sign', () => {
    assert.deepEqual(
      fresh.top_pnl_winners.map((trader) => trader.realized_pnl),
      [5],
    )
    assert.deepEqual(
      fresh.top_pnl_losers.map((trader) => trader.realized_pnl),
      [-10],
    )
    assert.ok(fresh.top_pnl_winners.every((trader) => !trader.pnl_formatted.includes('+-')))
  })
  await t.test('the volume basis names single-sided taker market volume and fill notional', () => {
    assert.ok(fresh._notices?.some((notice) => /single-sided taker trade volume/.test(notice)))
    assert.equal(fresh.overview.volume_basis, 'single_sided_taker')
  })

  const cached = (await callTool({ timeframe: '1h', response_format: 'full' })).structuredContent
  await t.test('cache hits retain the evidence limitation notice', () => {
    assert.equal(cached._cache?.hit, true)
    assert.ok(cached._notices?.some((notice) => /liquidation/i.test(notice)))
    assert.equal(aggregationRequests, 1)
  })

  head += 10
  now = initialTime + 30_050
  const moved = (await callTool({ timeframe: '1h', response_format: 'full' })).structuredContent
  await t.test('a head refresh cannot relabel cached rows as a new scan', () => {
    assert.equal(aggregationRequests, 2)
    assert.equal(moved._cache, undefined)
    assert.equal(moved._freshness.window_to_block, head)
    assert.equal(moved._coverage.analyzed_to_block, head)
    assert.equal(moved._coverage.window_to_block, head)
    assert.ok(moved._meta.queried_blocks.endsWith(`-${head}`))
  })

  for (const [coin, label, ratio] of [
    ['CLOSE_ONLY', 'No opening fills', null],
    ['SHORT_ONLY', 'Short-biased', 0],
    ['BALANCED', 'Balanced', 1],
  ] as const) {
    const payload = (await callTool({ timeframe: '1h', response_format: 'full', coin: [coin] })).structuredContent
    await t.test(`opening fill bias for ${coin}`, () => {
      assert.equal(payload.overview.long_short_label, label)
      assert.equal(payload.overview.long_short_ratio, ratio)
      assert.equal(payload.volume_by_coin[0].long_short_ratio, ratio)
    })
  }

  for (const [scenario, expectedUsd] of [
    ['FEE_USDC', 2.05],
    ['FEE_REBATE', -1],
    ['FEE_MIXED', null],
    ['FEE_MISSING', null],
    ['FEE_INVALID', null],
    ['FEE_BAD_AMOUNT', null],
  ] as const) {
    for (const response_format of ['full', 'compact', 'summary']) {
      const payload = (await callTool({ timeframe: '1h', response_format, coin: [scenario] })).structuredContent
      await t.test(`${response_format} fee units for ${scenario}`, () => {
        assert.equal(payload.overview.total_fees_usd, expectedUsd)
        assert.equal(payload.overview.fees_status, expectedUsd === null ? 'unavailable' : 'available')
        if (scenario === 'FEE_MIXED') {
          assert.deepEqual(payload.overview.fees_by_token, [
            { fee_token: 'HYPE', total_fees: '-0.25' },
            { fee_token: 'USDC', total_fees: '3.5' },
          ])
          assert.ok(payload._notices?.some((notice) => /fee.*USDC/i.test(notice)))
          if (response_format !== 'summary') {
            assert.equal(payload.volume_by_coin.find((row) => row.coin === 'BTC')?.fees_usd, null)
            assert.equal(payload.volume_by_coin.find((row) => row.coin === 'ETH')?.fees_usd, 1.5)
          }
        }
      })
    }
  }

  for (const response_format of ['compact', 'summary']) {
    const payload = (await callTool({ timeframe: '1h', response_format })).structuredContent
    await t.test(`${response_format} keeps liquidation availability explicit`, () => {
      assert.equal(payload.liquidations.status, 'unavailable')
      assert.equal(payload.liquidations.count, null)
      assert.equal(payload.overview.long_short_ratio, null)
    })
  }

  const pairPayload = (await callTool({ timeframe: '1h', response_format: 'full', coin: ['MAKER_TAKER_PAIR'] }))
    .structuredContent
  await t.test(
    'maker/taker pairs deduplicate market volume, measure taker opening bias, and separate builder fees',
    () => {
      assert.equal(pairPayload.overview.total_fills, 5)
      assert.equal(pairPayload.overview.matched_trades, 2)
      assert.equal(pairPayload.overview.total_volume_usd, 400)
      assert.equal(pairPayload.overview.total_fill_notional_usd, 800)
      assert.equal(pairPayload.overview.volume_basis, 'single_sided_taker')
      // Taker opens: $300 Open Long vs $100 Open Short => 3.0 Long-biased
      // Even though all-rows open counts are 2 Open Long vs 3 Open Short (0.667)
      assert.equal(pairPayload.overview.long_short_ratio, 3)
      assert.equal(pairPayload.overview.long_short_label, 'Long-biased')
      assert.equal(pairPayload.overview.long_short_basis, 'taker_opening_notional')
      assert.equal(pairPayload.overview.open_fill_count_ratio, 0.667)
      assert.equal(pairPayload.overview.builder_fees_usd, 0.75)
      assert.equal(pairPayload.overview.builder_fee_fills, 1)
      assert.equal(pairPayload.volume_by_coin[0].volume_usd, 400)
      assert.equal(pairPayload.volume_by_coin[0].fill_notional_usd, 800)
      assert.equal(pairPayload.volume_by_coin[0].long_short_ratio, 3)
      assert.equal(pairPayload.volume_by_coin[0].open_fill_count_ratio, 0.667)
    },
  )

  const timeFiltered = (
    await callTool({
      from_timestamp: 1_700_999_000,
      to_timestamp: 1_700_999_600,
      response_format: 'full',
      coin: ['TIME_FILTER'],
    })
  ).structuredContent
  await t.test('explicit timestamp windows filter fills by fill.time and disclose inclusive-second semantics', () => {
    assert.equal(timeFiltered.overview.total_fills, 1)
    assert.equal(timeFiltered.overview.total_volume_usd, 200)
    assert.ok(timeFiltered._notices?.some((notice) => /inclusive of the start and end second/i.test(notice)))
  })
})

test('tied PnL and volume rankings stay deterministic across every cursor page even when fill order permutes', async (t) => {
  clearDatasetCaches()
  clearTimeframeCaches()
  t.after(() => {
    clearDatasetCaches()
    clearTimeframeCaches()
  })
  type PagePayload = {
    top_traders_by_volume: Array<{ user: string; rank: number; volume_usd: number }>
    top_pnl_winners: Array<{ user: string; rank: number; realized_pnl: number }>
    top_pnl_losers: Array<{ user: string; rank: number; realized_pnl: number }>
    _pagination: { has_more: boolean; next_cursor?: string }
  }
  type ToolResult = { structuredContent: PagePayload }

  let callTool: ((args: Record<string, unknown>) => Promise<ToolResult>) | undefined
  const server = {
    registerTool: (
      _name: string,
      config: { inputSchema: z.ZodType<Record<string, unknown>> },
      handler: (args: Record<string, unknown>, context: unknown) => Promise<ToolResult>,
    ) => {
      callTool = (args) => handler(config.inputSchema.parse(args), {})
    },
  } as unknown as McpServer
  registerHyperliquidAnalyticsTool(server)
  assert.ok(callTool)

  // Build 18 winners and 18 losers with heavy ties at the cent (including exact ties
  // and sub-cent differences like 1.004 vs 1.001 that both round to 1.00) plus 2 zero-PnL traders.
  const addr = (index: number) => `0x${index.toString(16).padStart(40, '0')}`
  const expectedWinners: string[] = []
  const expectedLosers: string[] = []
  const expectedAllTraders: string[] = []
  const baseFills: Record<string, unknown>[] = []

  // Winners: 6 exact ties at 1.00, 6 sub-cent ties around 1.00 (1.001..1.004), 6 exact ties at 5.00
  const winnerPnls = [
    '5.00',
    '5.00',
    '5.00',
    '5.00',
    '5.00',
    '5.00',
    '1.004',
    '1.003',
    '1.002',
    '1.001',
    '1.001',
    '1.001',
    '1.00',
    '1.00',
    '1.00',
    '1.00',
    '1.00',
    '1.00',
  ]
  winnerPnls.forEach((pnl, i) => {
    const user = addr(100 + i)
    expectedWinners.push(user)
    expectedAllTraders.push(user)
    // Split across two fills so summation order is exercised too.
    baseFills.push(fill({ user, px: '100', sz: '1', closedPnl: pnl, crossed: true }))
    baseFills.push(fill({ user, px: '100', sz: '1', closedPnl: '0', crossed: false }))
  })

  // Losers: 6 exact ties at -5.00, 6 sub-cent ties around -1.00, 6 exact ties at -1.00
  const loserPnls = [
    '-5.00',
    '-5.00',
    '-5.00',
    '-5.00',
    '-5.00',
    '-5.00',
    '-1.004',
    '-1.003',
    '-1.002',
    '-1.001',
    '-1.001',
    '-1.001',
    '-1.00',
    '-1.00',
    '-1.00',
    '-1.00',
    '-1.00',
    '-1.00',
  ]
  loserPnls.forEach((pnl, i) => {
    const user = addr(200 + i)
    expectedLosers.push(user)
    expectedAllTraders.push(user)
    baseFills.push(fill({ user, px: '100', sz: '1', closedPnl: pnl, crossed: true }))
    baseFills.push(fill({ user, px: '100', sz: '1', closedPnl: '0', crossed: false }))
  })

  // Two zero-PnL traders (exact sum = 0 across opposing fills)
  for (let i = 0; i < 2; i += 1) {
    const user = addr(300 + i)
    expectedAllTraders.push(user)
    baseFills.push(fill({ user, px: '100', sz: '1', closedPnl: '0.1', crossed: true }))
    baseFills.push(fill({ user, px: '100', sz: '1', closedPnl: '0.2', crossed: true }))
    baseFills.push(fill({ user, px: '100', sz: '1', closedPnl: '-0.3', crossed: false }))
  }

  let streamCalls = 0
  const fromTs = 1_781_784_000
  const toTs = 1_781_787_600
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
    if (url.pathname === '/datasets') {
      return json([{ dataset: 'hyperliquid-fills', aliases: [], metadata: { kind: 'hyperliquidFills' } }])
    }
    if (url.pathname.endsWith('/metadata')) return json({ start_block: 0 })
    if (url.pathname.endsWith('/head') || url.pathname.endsWith('/finalized-head')) return json({ number: 20_000 })
    if (url.pathname.includes('/timestamps/')) {
      const ts = Number(url.pathname.split('/').at(-2))
      return json({ block_number: 10_000 + (ts - fromTs) })
    }
    const query = JSON.parse(String(init?.body)) as { fromBlock: number; toBlock: number; fills?: unknown[] }
    if (query.fills) {
      streamCalls += 1
      // Permute fill arrival order differently on every page call to simulate concurrent chunks.
      const shift = (streamCalls * 7) % baseFills.length
      const permuted =
        streamCalls % 2 === 0
          ? [...baseFills.slice(shift), ...baseFills.slice(0, shift)].reverse()
          : [...baseFills.slice(shift), ...baseFills.slice(0, shift)]
      return json({
        header: { number: query.toBlock, timestamp: (fromTs + (query.toBlock - 10_000)) * 1000 },
        fills: permuted,
      })
    }
    const blocks = Array.from({ length: query.toBlock - query.fromBlock + 1 }, (_, i) => {
      const number = query.fromBlock + i
      return { header: { number, timestamp: (fromTs + (number - 10_000)) * 1000 } }
    })
    return new Response(`${blocks.map((block) => JSON.stringify(block)).join('\n')}\n`)
  })

  const seenWinners: string[] = []
  const seenLosers: string[] = []
  const seenTraders: string[] = []
  let cursor: string | undefined
  let pages = 0

  do {
    const result = (
      await callTool(
        cursor
          ? { cursor }
          : {
              network: 'hyperliquid-fills',
              coin: ['TIED_PNL'],
              from_timestamp: fromTs,
              to_timestamp: toTs,
              section_limit: 5,
              response_format: 'full',
            },
      )
    ).structuredContent
    pages += 1
    seenWinners.push(...result.top_pnl_winners.map((row) => row.user))
    seenLosers.push(...result.top_pnl_losers.map((row) => row.user))
    seenTraders.push(...result.top_traders_by_volume.map((row) => row.user))
    cursor = result._pagination.has_more ? result._pagination.next_cursor : undefined
    assert.ok(pages <= 20, 'cursor walk should terminate cleanly')
  } while (cursor)

  assert.equal(seenWinners.length, expectedWinners.length, 'every winner must appear once across cursor pages')
  assert.equal(new Set(seenWinners).size, expectedWinners.length, 'no winner may be repeated across pages')
  assert.deepEqual([...seenWinners].sort(), [...expectedWinners].sort())

  assert.equal(seenLosers.length, expectedLosers.length, 'every loser must appear once across cursor pages')
  assert.equal(new Set(seenLosers).size, expectedLosers.length, 'no loser may be repeated across pages')
  assert.deepEqual([...seenLosers].sort(), [...expectedLosers].sort())

  assert.equal(seenTraders.length, expectedAllTraders.length, 'every trader must appear once in volume ranking')
  assert.equal(new Set(seenTraders).size, expectedAllTraders.length, 'no trader may be repeated in volume ranking')
  assert.deepEqual([...seenTraders].sort(), [...expectedAllTraders].sort())

  // Sub-cent ordering: 1.004 (addr 106) precedes 1.003 (107) precedes 1.002 (108) precedes 1.001 (109, 110, 111)
  assert.deepEqual(seenWinners.slice(6, 12), [addr(106), addr(107), addr(108), addr(109), addr(110), addr(111)])
  // Exact-tie ordering breaks ascending by user address
  assert.deepEqual(seenWinners.slice(0, 6), [addr(100), addr(101), addr(102), addr(103), addr(104), addr(105)])
  assert.deepEqual(seenLosers.slice(6, 12), [addr(206), addr(207), addr(208), addr(209), addr(210), addr(211)])
})
