import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'

import { clearDatasetCaches } from '../../cache/datasets.js'
import { registerContractDeploymentTool } from './contract-deployment.js'

describe('portal_evm_get_contract_deployment trace filtering', () => {
  it('skips reverted create traces and returns the successful deployment trace', async (t) => {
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
    registerContractDeploymentTool(server)
    assert.ok(callTool)

    const target = '0xcccccccccccccccccccccccccccccccccccccccc'
    const deployer = '0xdddddddddddddddddddddddddddddddddddddddd'

    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
      const url = new URL(String(input))
      if (url.pathname === '/datasets') {
        return Response.json([{ dataset: 'ethereum-mainnet', aliases: ['ethereum'], metadata: { kind: 'evm' } }])
      }
      if (url.pathname.endsWith('/head') || url.pathname.endsWith('/finalized-head')) {
        return Response.json({ number: 500 })
      }
      if (url.pathname.endsWith('/metadata')) return Response.json({ start_block: 0 })
      if (url.pathname.endsWith('/stream')) {
        return new Response(
          [
            {
              header: { number: 499, timestamp: 1_700_000_000 },
              transactions: [{ transactionIndex: 0, hash: '0xok', from: deployer, to: null, status: 1 }],
              traces: [
                {
                  transactionIndex: 0,
                  createFrom: deployer,
                  createResultAddress: target,
                  createResultGasUsed: '0x5208',
                  error: null,
                },
              ],
            },
            {
              header: { number: 500, timestamp: 1_700_000_012 },
              transactions: [{ transactionIndex: 0, hash: '0xreverted', from: deployer, to: null, status: 0 }],
              traces: [
                {
                  transactionIndex: 0,
                  createFrom: deployer,
                  createResultAddress: target,
                  createResultGasUsed: '0x5208',
                  error: 'Reverted',
                },
              ],
            },
          ]
            .map((row) => JSON.stringify(row))
            .join('\n'),
          { status: 200 },
        )
      }
      throw new Error(`Unexpected fetch: ${url.pathname}`)
    })

    const result = await callTool({
      network: 'ethereum',
      contract_address: target,
      from_block: 499,
    })

    assert.equal(Array.isArray(result.structuredContent.items), true)
    assert.equal(result.structuredContent.items.length, 1)
    assert.equal(result.structuredContent.items[0].transaction_hash, '0xok')
    assert.equal(result.structuredContent.items[0].block_number, 499)
    assert.equal(result.structuredContent.items[0].chain_kind, 'evm')
  })
})
