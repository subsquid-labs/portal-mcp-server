import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/server'

import { createPortalServer } from '../server.js'
import { ActionableError } from './errors.js'
import { formatToolError } from './tool-error.js'

describe('formatToolError', () => {
  it('marks pagination not_applicable and echoes retry_cursor on retryable 429 errors with a cursor', () => {
    const cursor = 'eyJwYWdlIjo2fQ.signature'
    const err = new ActionableError('Portal rate limit exceeded (429).', ['Wait a moment and retry.'], undefined, {
      code: 'rate_limited',
      origin: 'upstream',
      retryable: true,
      retryAfterMs: 10_000,
    })

    const result = formatToolError(err, 'portal_hyperliquid_get_analytics', { cursor })
    const payload = result.structuredContent as Record<string, any>

    assert.equal(result.isError, true)
    assert.equal(payload.error.code, 'rate_limited')
    assert.equal(payload.error.retryable, true)
    assert.equal(payload.error.retry_after_ms, 10_000)
    assert.equal(payload._pagination.kind, 'not_applicable')
    assert.equal('has_more' in payload._pagination, false, 'errors must not claim has_more: false')
    assert.equal(payload._pagination.retry_cursor, cursor)
    assert.equal(payload._coverage.result_complete, false)
    assert.equal(payload._execution.kind, 'failed')
    assert.deepEqual(payload.next_steps.actions[0], {
      label: 'Retry this page with the same cursor',
      intent: 'continue',
      target: '_pagination.retry_cursor',
      executable: true,
      tool: 'portal_hyperliquid_get_analytics',
      arguments: { cursor },
      cursor_path: '_pagination.retry_cursor',
    })
  })

  it('does not echo a cursor when the error is not retryable', () => {
    const err = new ActionableError('This cursor is invalid.', ['Omit cursor to start a fresh query.'], undefined, {
      code: 'invalid_cursor',
      origin: 'client_input',
      retryable: false,
    })

    const result = formatToolError(err, 'portal_hyperliquid_get_analytics', { cursor: 'bad-cursor' })
    const payload = result.structuredContent as Record<string, any>

    assert.equal(payload._pagination.kind, 'not_applicable')
    assert.equal('has_more' in payload._pagination, false)
    assert.equal(payload._pagination.retry_cursor, undefined)
    assert.equal(
      payload.next_steps.actions.some((action: Record<string, unknown>) => action.executable === true),
      false,
    )
  })

  it('omits has_more and retry_cursor on errors without a cursor', () => {
    const result = formatToolError(new Error('upstream exploded'), 'portal_get_head')
    const payload = result.structuredContent as Record<string, any>

    assert.deepEqual(payload._pagination, { kind: 'not_applicable' })
    assert.equal('has_more' in payload._pagination, false)
  })

  it('propagates a request cursor into a 429 tool error through createPortalServer', async (t) => {
    const cursor = 'eyJwYWdlIjo3fQ.retry-token'
    const server = createPortalServer({ transport: 'stdio' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'tool-error-test', version: '1.0.0' })

    server.registerTool(
      '__test_rate_limited_cursor',
      {
        description: 'Test tool that throws a retryable 429',
        inputSchema: {
          cursor: (await import('zod')).z.string().optional(),
        },
      },
      async () => {
        throw new ActionableError('Portal rate limit exceeded (429).', ['Retry after backoff.'], undefined, {
          code: 'rate_limited',
          origin: 'upstream',
          retryable: true,
          retryAfterMs: 10_000,
        })
      },
    )

    t.after(async () => {
      await client.close().catch(() => undefined)
      await server.close().catch(() => undefined)
    })

    await server.connect(serverTransport)
    await client.connect(clientTransport)

    const result = await client.callTool({
      name: '__test_rate_limited_cursor',
      arguments: { cursor },
    })
    const text = (result.content as Array<{ text?: string }>)[0]?.text ?? '{}'
    const payload = JSON.parse(text) as Record<string, any>

    assert.equal(result.isError, true)
    assert.equal(payload.error.code, 'rate_limited')
    assert.equal(payload.error.retryable, true)
    assert.equal(payload.error.retry_after_ms, 10_000)
    assert.equal(payload._pagination.kind, 'not_applicable')
    assert.equal('has_more' in payload._pagination, false)
    assert.equal(payload._pagination.retry_cursor, cursor)
  })
})
