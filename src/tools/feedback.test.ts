import assert from 'node:assert/strict'
import { it } from 'node:test'

import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { feedbackWebhook, isToolEnabled, narrowToolSelection, resolveDeploymentToolSelection } from '../toolsets.js'

const name = 'portal_submit_feedback'
const webhook = 'https://hooks.slack.com/services/example/workspace/test'
const report = {
  summary: 'Synthetic interval message',
  reproduction: 'Request a chart with an unsupported interval.',
  observed: 'A unit is missing.',
  expected: 'The error names the unit.',
  proposed_fix: 'Add a unit and a valid example. <@EXAMPLE>',
}

it('only enables feedback with an operator-configured Slack destination', () => {
  for (const raw of [undefined, 'http://hooks.slack.com/services/a/b/c', webhook + '?q=test', 'https://example.com']) {
    assert.equal(feedbackWebhook(raw), undefined)
    const selection = resolveDeploymentToolSelection({ MCP_FEEDBACK_SLACK_WEBHOOK_URL: raw, MCP_TOOLS: name })
    assert.equal(isToolEnabled(narrowToolSelection(selection, ['feedback']), name), false)
  }
  const enabled = resolveDeploymentToolSelection({ MCP_FEEDBACK_SLACK_WEBHOOK_URL: webhook })
  assert.equal(isToolEnabled(enabled, name), true)
  assert.equal(isToolEnabled(narrowToolSelection(enabled, ['evm']), name), false)
})

it('lists, validates and delivers a feedback report through MCP', async (t) => {
  // The server captures deployment configuration on its first import.
  const previous = process.env.MCP_FEEDBACK_SLACK_WEBHOOK_URL
  process.env.MCP_FEEDBACK_SLACK_WEBHOOK_URL = webhook
  t.after(() => {
    if (previous === undefined) delete process.env.MCP_FEEDBACK_SLACK_WEBHOOK_URL
    else process.env.MCP_FEEDBACK_SLACK_WEBHOOK_URL = previous
  })
  const { createPortalServer } = await import('../server.js')
  const server = createPortalServer({ transport: 'stdio', toolsets: ['feedback'] })
  const client = new Client({ name: 'feedback-test', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  t.after(async () => {
    await client.close()
    await server.close()
  })

  let reply = 'ok'
  const post = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, webhook)
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')
    assert.ok(init.signal)
    const body = JSON.parse(String(init.body))
    assert.equal(body.unfurl_links, false)
    assert.equal(body.unfurl_media, false)
    assert.equal(body.text.includes(report.summary), false)
    assert.ok(body.blocks.every((block: { text: { type: string } }) => block.text.type === 'plain_text'))
    for (const field of Object.values(report)) assert.ok(JSON.stringify(body.blocks).includes(field))
    if (reply === 'timeout') throw new Error(webhook)
    return new Response(reply, { status: 200 })
  })
  const listed = (await client.listTools()).tools
  assert.deepEqual(
    listed.map((tool) => tool.name),
    [name],
  )
  assert.deepEqual(listed[0].annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  })
  const guide = await client.readResource({ uri: 'sqd://tools' })
  assert.match(JSON.stringify(guide), /portal_submit_feedback/)
  const call = (args: Record<string, unknown>) => client.callTool({ name, arguments: args })
  for (const invalid of [
    { ...report, reproduction: '  ' },
    { ...report, channel: 'other' },
    { ...report, proposed_fix: 'x'.repeat(1201) },
  ]) {
    assert.equal((await call(invalid)).isError, true)
  }
  assert.equal(post.mock.callCount(), 0)
  const receipt = await call(report)
  assert.deepEqual(receipt.structuredContent, {
    status: 'submitted',
    message: 'The report was delivered for maintainer review.',
  })
  assert.equal(JSON.stringify(receipt).includes(report.summary), false)
  assert.equal((await call(report)).isError, true)
  assert.equal(post.mock.callCount(), 1)

  const base = Date.now()
  let offset = 0
  t.mock.method(Date, 'now', () => base + offset)
  for (const failure of ['unexpected response', 'timeout']) {
    offset += 61_000
    reply = failure
    const result = await call(report)
    assert.equal(result.isError, true)
    assert.equal(
      z.object({ error: z.object({ retryable: z.boolean() }) }).parse(result.structuredContent).error.retryable,
      false,
    )
    assert.equal(JSON.stringify(result).includes(webhook), false)
  }
  assert.equal(post.mock.callCount(), 3)
})
