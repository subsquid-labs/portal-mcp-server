import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'

import { clearDatasetCaches } from '../../cache/datasets.js'
import { clearTimeframeCaches } from '../../helpers/timeframe.js'
import { registerQueryHyperliquidFillsTool } from './query-fills.js'

describe('portal_hyperliquid_query_fills cursor filter preservation', () => {
  it('preserves user and builder filters on cursor follow-up pages', async (t) => {
    clearDatasetCaches()
    clearTimeframeCaches()
    t.after(() => {
      clearDatasetCaches()
      clearTimeframeCaches()
    })

    let callTool: ((args: Record<string, unknown>) => Promise<{ structuredContent: Record<string, any> }>) | undefined
    const server = {
      registerTool: (
        _name: string,
        config: { inputSchema: z.ZodType<Record<string, unknown>> },
        handler: (args: Record<string, unknown>) => Promise<{ structuredContent: Record<string, any> }>,
      ) => {
        callTool = (args) => handler(config.inputSchema.parse(args))
      },
    } as unknown as McpServer
    registerQueryHyperliquidFillsTool(server)
    assert.ok(callTool)

    const userAddress = '0x1111111111111111111111111111111111111111'
    const builderAddress = '0x2222222222222222222222222222222222222222'
    const capturedFillFilters: Record<string, unknown>[] = []

    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/datasets') {
        return Response.json([{ dataset: 'hyperliquid-fills', aliases: [], metadata: { kind: 'hyperliquidFills' } }])
      }
      if (url.pathname.endsWith('/head') || url.pathname.endsWith('/finalized-head')) {
        return Response.json({ number: 100 })
      }
      if (url.pathname.endsWith('/metadata')) return Response.json({ start_block: 0 })
      if (url.pathname.endsWith('/stream')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        const filter = (body.fills?.[0] ?? {}) as Record<string, unknown>
        capturedFillFilters.push(filter)
        const rows = [
          {
            header: { number: 99, timestamp: 1_700_000_099_000 },
            fills: [
              {
                fillIndex: 0,
                user: userAddress,
                builder: builderAddress,
                coin: 'BTC',
                px: '90000',
                sz: '0.1',
                side: 'B',
                dir: 'Open Long',
                fee: '1',
                feeToken: 'USDC',
                crossed: true,
                time: 1_700_000_099_000,
                hash: '0xaa',
              },
            ],
          },
          {
            header: { number: 100, timestamp: 1_700_000_100_000 },
            fills: [
              {
                fillIndex: 0,
                user: userAddress,
                builder: builderAddress,
                coin: 'BTC',
                px: '90100',
                sz: '0.2',
                side: 'A',
                dir: 'Close Long',
                fee: '2',
                feeToken: 'USDC',
                crossed: true,
                time: 1_700_000_100_000,
                hash: '0xbb',
              },
            ],
          },
        ].filter((block) => block.header.number >= body.fromBlock && block.header.number <= body.toBlock)
        return new Response(rows.map((r) => JSON.stringify(r)).join('\n'), { status: 200 })
      }
      throw new Error(`Unexpected fetch: ${url.pathname}`)
    })

    const page1 = await callTool({
      from_block: 99,
      to_block: 100,
      user: [userAddress],
      builder: [builderAddress],
      limit: 1,
      response_format: 'compact',
    })
    const nextCursor = page1.structuredContent._pagination?.next_cursor
    assert.equal(typeof nextCursor, 'string')
    assert.equal(page1.structuredContent.items[0].timestamp, 1_700_000_100)

    await callTool({ cursor: nextCursor })
    assert.equal(capturedFillFilters.length >= 2, true)
    for (const filter of capturedFillFilters) {
      assert.deepEqual(filter.user, [userAddress])
      assert.deepEqual(filter.builder, [builderAddress])
    }
  })
})
