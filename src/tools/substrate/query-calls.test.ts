import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'

import { clearDatasetCaches } from '../../cache/datasets.js'
import { registerSubstrateQueryCallsTool } from './query-calls.js'

describe('portal_substrate_query_calls call_names pagination', () => {
  it('counts only calls matching call_names so include_subcalls does not stop pagination early', async (t) => {
    clearDatasetCaches()
    t.after(() => clearDatasetCaches())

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
    registerSubstrateQueryCallsTool(server)
    assert.ok(callTool)

    let queriedOlderChunk = false
    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/datasets') {
        return Response.json([{ dataset: 'polkadot', aliases: [], metadata: { kind: 'substrate' } }])
      }
      if (url.pathname.endsWith('/head') || url.pathname.endsWith('/finalized-head')) {
        return Response.json({ number: 400 })
      }
      if (url.pathname.endsWith('/metadata')) return Response.json({ start_block: 0 })
      if (url.pathname.endsWith('/stream')) {
        const body = JSON.parse(String(init?.body ?? '{}'))
        if (body.toBlock <= 200) queriedOlderChunk = true
        const rows = [
          // Older chunk: 1 matching batch + 3 subcalls
          {
            header: { number: 150, hash: '0x150', timestamp: 1_700_000_150_000 },
            calls: [
              { extrinsicIndex: 0, address: [], name: 'Utility.batch', success: true },
              { extrinsicIndex: 0, address: [0], name: 'Balances.transferKeepAlive', success: true },
              { extrinsicIndex: 0, address: [1], name: 'Balances.transferKeepAlive', success: true },
              { extrinsicIndex: 0, address: [2], name: 'Balances.transferKeepAlive', success: true },
            ],
          },
          // Newer chunk: 2 matching batches + 6 subcalls (8 raw calls total, exceeding limit+1=3 if unfiltered)
          {
            header: { number: 350, hash: '0x350', timestamp: 1_700_000_350_000 },
            calls: [
              { extrinsicIndex: 0, address: [], name: 'Utility.batch', success: true },
              { extrinsicIndex: 0, address: [0], name: 'Balances.transferKeepAlive', success: true },
              { extrinsicIndex: 0, address: [1], name: 'Balances.transferKeepAlive', success: true },
              { extrinsicIndex: 0, address: [2], name: 'Balances.transferKeepAlive', success: true },
              { extrinsicIndex: 1, address: [], name: 'Utility.batch', success: true },
              { extrinsicIndex: 1, address: [0], name: 'System.remark', success: true },
              { extrinsicIndex: 1, address: [1], name: 'System.remark', success: true },
              { extrinsicIndex: 1, address: [2], name: 'System.remark', success: true },
            ],
          },
        ].filter((block) => block.header.number >= body.fromBlock && block.header.number <= body.toBlock)
        return new Response(rows.map((row) => JSON.stringify(row)).join('\n'), { status: 200 })
      }
      throw new Error(`Unexpected fetch: ${url.pathname}`)
    })

    const result = await callTool({
      network: 'polkadot',
      from_block: 1,
      to_block: 400,
      call_names: ['Utility.batch'],
      include_subcalls: true,
      limit: 2,
      response_format: 'full',
    })

    assert.equal(queriedOlderChunk, true)
    assert.equal(result.structuredContent.items.length, 2)
    assert.equal(result.structuredContent._pagination.has_more, true)
    assert.equal(typeof result.structuredContent._pagination.next_cursor, 'string')
  })
})
