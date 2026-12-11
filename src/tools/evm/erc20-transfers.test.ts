import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'

import { clearDatasetCaches } from '../../cache/datasets.js'
import { EVENT_SIGNATURES } from '../../constants/index.js'
import { registerGetErc20TransfersTool } from './erc20-transfers.js'

describe('portal_evm_query_token_transfers ERC-20 filtering', () => {
  it('excludes 4-topic ERC-721 Transfer logs and returns only 3-topic ERC-20 transfers', async (t) => {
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
    registerGetErc20TransfersTool(server)
    assert.ok(callTool)

    const fromTopic = `0x${'0'.repeat(24)}${'1'.repeat(40)}`
    const toTopic = `0x${'0'.repeat(24)}${'2'.repeat(40)}`
    const tokenIdTopic = `0x${'0'.repeat(62)}2a`

    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.pathname === '/datasets') {
        return Response.json([{ dataset: 'ethereum-mainnet', aliases: ['ethereum'], metadata: { kind: 'evm' } }])
      }
      if (url.pathname.endsWith('/head') || url.pathname.endsWith('/finalized-head')) {
        return Response.json({ number: 20_000_000 })
      }
      if (url.pathname.endsWith('/metadata')) return Response.json({ start_block: 0 })
      if (url.hostname.includes('coingecko')) {
        return Response.json({ tokens: [] })
      }
      if (url.pathname.endsWith('/stream')) {
        return new Response(
          JSON.stringify({
            header: { number: 20_000_000, timestamp: 1_700_000_000 },
            logs: [
              {
                transactionHash: '0xerc721',
                logIndex: 0,
                address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                topics: [EVENT_SIGNATURES.TRANSFER_ERC20, fromTopic, toTopic, tokenIdTopic],
                data: '0x',
              },
              {
                transactionHash: '0xerc20',
                logIndex: 1,
                address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                topics: [EVENT_SIGNATURES.TRANSFER_ERC20, fromTopic, toTopic],
                data: `0x${'0'.repeat(62)}64`,
              },
            ],
          }),
          { status: 200 },
        )
      }
      throw new Error(`Unexpected fetch: ${url.href}`)
    })

    const result = await callTool({
      network: 'ethereum',
      from_block: 20_000_000,
      to_block: 20_000_000,
      limit: 10,
    })

    assert.equal(result.structuredContent.items.length, 1)
    assert.equal(result.structuredContent.items[0].transaction_hash, '0xerc20')
    assert.equal(result.structuredContent.items[0].value_decimal, '100')
  })
})
