import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'

import type { McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'

import { clearDatasetCaches } from '../../cache/datasets.js'
import { clearTimeframeCaches } from '../../helpers/timeframe.js'
import { registerHyperliquidOhlcTool } from './ohlc.js'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  clearDatasetCaches()
  clearTimeframeCaches()
})

test('portal_hyperliquid_get_ohlc deduplicates market volume with crossed=true and keeps account volume for user filters', async () => {
  type OhlcPayload = {
    summary: {
      total_fills: number
      total_trades: number
      total_volume: string
      total_base_volume: string
      volume_basis: string
    }
    ohlc: Array<{
      open: string | null
      high: string | null
      low: string | null
      close: string | null
      volume: string
      base_volume: string
      vwap: string | null
      fill_count: number
      trade_count: number
    }>
    _notices?: string[]
  }
  type ToolResult = { structuredContent: OhlcPayload }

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
  registerHyperliquidOhlcTool(server)
  assert.ok(callTool)

  const fromTs = 1_781_784_000
  const toTs = 1_781_784_299
  const headBlock = 2_000

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname === '/datasets') {
      return Response.json([{ dataset: 'hyperliquid-fills', aliases: [], metadata: { kind: 'hyperliquidFills' } }])
    }
    if (url.pathname.endsWith('/metadata')) return Response.json({ start_block: 0 })
    if (url.pathname.endsWith('/head') || url.pathname.endsWith('/finalized-head')) {
      return Response.json({ number: headBlock })
    }
    if (url.pathname.includes('/timestamps/')) {
      const ts = Number(url.pathname.split('/').at(-2))
      return Response.json({ block_number: 1_000 + (ts - fromTs) })
    }
    assert.ok(url.pathname.endsWith('/stream'))
    const query = JSON.parse(String(init?.body)) as {
      fromBlock: number
      toBlock: number
      fills?: Array<{ user?: string[] }>
      fields?: { fill?: { crossed?: boolean } }
    }
    if (query.fills) {
      assert.equal(query.fields?.fill?.crossed, true, 'OHLC must request crossed to avoid 2x volume')
      if (query.fromBlock > 1_010 || query.toBlock < 1_010) {
        return new Response('')
      }
      const userFilter = query.fills[0]?.user?.[0]
      const fills = userFilter
        ? [
            // One user trading once as taker and once as maker
            { time: (fromTs + 10) * 1000, fillIndex: 0, px: '60000', sz: '1', crossed: true },
            { time: (fromTs + 20) * 1000, fillIndex: 1, px: '62000', sz: '1', crossed: false },
          ]
        : [
            // Matched trade 1: taker + maker at 60000 x 1
            { time: (fromTs + 10) * 1000, fillIndex: 0, px: '60000', sz: '1', crossed: true },
            { time: (fromTs + 10) * 1000, fillIndex: 1, px: '60000', sz: '1', crossed: false },
            // Matched trade 2: taker + maker at 62000 x 1
            { time: (fromTs + 20) * 1000, fillIndex: 2, px: '62000', sz: '1', crossed: true },
            { time: (fromTs + 20) * 1000, fillIndex: 3, px: '62000', sz: '1', crossed: false },
          ]
      return new Response(`${JSON.stringify({ header: { number: 1_010, timestamp: (fromTs + 10) * 1000 }, fills })}\n`)
    }
    const blocks = Array.from({ length: query.toBlock - query.fromBlock + 1 }, (_, index) => {
      const number = query.fromBlock + index
      return { header: { number, timestamp: (fromTs + (number - 1_000)) * 1000 } }
    })
    return new Response(`${blocks.map((block) => JSON.stringify(block)).join('\n')}\n`)
  }

  const market = (
    await callTool({
      network: 'hyperliquid-fills',
      coin: 'BTC',
      interval: '5m',
      from_timestamp: fromTs,
      to_timestamp: toTs,
    })
  ).structuredContent

  assert.equal(market.summary.total_fills, 4)
  assert.equal(market.summary.total_trades, 2)
  assert.equal(market.summary.total_volume, '122000')
  assert.equal(market.summary.total_base_volume, '2')
  assert.equal(market.summary.volume_basis, 'single_sided_taker')
  assert.equal(market.ohlc[0].open, '60000')
  assert.equal(market.ohlc[0].close, '62000')
  assert.equal(market.ohlc[0].volume, '122000')
  assert.equal(market.ohlc[0].base_volume, '2')
  assert.equal(market.ohlc[0].vwap, '61000')
  assert.equal(market.ohlc[0].fill_count, 4)
  assert.equal(market.ohlc[0].trade_count, 2)
  assert.ok(market._notices?.some((notice) => /single-sided taker volume/i.test(notice)))

  const trader = (
    await callTool({
      network: 'hyperliquid-fills',
      coin: 'BTC',
      interval: '5m',
      from_timestamp: fromTs,
      to_timestamp: toTs,
      user: '0xaaaa000000000000000000000000000000000001',
    })
  ).structuredContent

  assert.equal(trader.summary.total_fills, 2)
  assert.equal(trader.summary.total_trades, 2)
  assert.equal(trader.summary.total_volume, '122000')
  assert.equal(trader.summary.total_base_volume, '2')
  assert.equal(trader.summary.volume_basis, 'account_fill_notional')
  assert.ok(trader._notices?.some((notice) => /trader's own fills/i.test(notice)))
})
