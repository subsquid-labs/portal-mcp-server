import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { ActionableError, sanitizeText } from '../helpers/errors.js'
import { getPortalToolTitle } from '../helpers/mcp-registration.js'
import { combineAbortSignals, getPortalRequestSignal } from '../helpers/request-context.js'
import { buildToolDescription } from '../helpers/tool-ux.js'
import { isToolActive } from '../toolsets.js'
import { npmVersion } from '../version.js'

export const FEEDBACK_TOOL = 'portal_submit_feedback'

const field = (max: number) => z.string().trim().min(1).max(max)
const inputSchema = z.strictObject({
  summary: field(160).describe('One sentence identifying the problem.'),
  reproduction: field(1500).describe('Affected tool and minimal steps using public or synthetic inputs.'),
  observed: field(1000).describe('What the tool returned or did.'),
  expected: field(1000).describe('What should have happened.'),
  proposed_fix: field(1200).describe('Suggested change or investigation for the maintainer to review.'),
})

type Feedback = z.infer<typeof inputSchema>

// Shared across the short-lived server instances used by stateless HTTP.
let nextSubmissionAt = 0

function section(label: string, value: string) {
  return { type: 'section', text: { type: 'plain_text', text: `${label}\n${sanitizeText(value)}`, emoji: false } }
}

async function submitFeedback(webhook: string, report: Feedback) {
  const now = Date.now()
  if (now < nextSubmissionAt) {
    throw new ActionableError(
      'Feedback submissions are temporarily rate limited.',
      ['Wait before submitting again.'],
      undefined,
      {
        code: 'rate_limited',
        origin: 'server',
        retryable: true,
        retryAfterMs: nextSubmissionAt - now,
      },
    )
  }
  nextSubmissionAt = now + 60_000
  const payload = {
    text: 'Portal MCP feedback submitted for review.',
    unfurl_links: false,
    unfurl_media: false,
    blocks: [
      section('Portal MCP feedback', `Version ${npmVersion} · Submitted for maintainer review`),
      section('Summary', report.summary),
      section('Steps to reproduce', report.reproduction),
      section('Observed', report.observed),
      section('Expected', report.expected),
      section('Proposed fix', report.proposed_fix),
    ],
  }

  let accepted = false
  try {
    const response = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: combineAbortSignals(getPortalRequestSignal(), AbortSignal.timeout(5000)),
    })
    accepted = response.status === 200 && (await response.text()).trim() === 'ok'
  } catch {
    // Delivery can be ambiguous after a timeout. Never replay a write automatically.
  }
  if (!accepted) {
    throw new ActionableError(
      'Feedback delivery could not be confirmed.',
      ['Check with a maintainer before resubmitting.'],
      undefined,
      {
        code: 'upstream_error',
        origin: 'upstream',
        retryable: false,
      },
    )
  }
  const receipt = { status: 'submitted', message: 'The report was delivered for maintainer review.' }
  return { content: [{ type: 'text' as const, text: JSON.stringify(receipt) }], structuredContent: receipt }
}

export function registerFeedbackTool(server: McpServer, webhook: string | undefined) {
  if (!webhook || !isToolActive(FEEDBACK_TOOL)) return
  server.registerTool(
    FEEDBACK_TOOL,
    {
      title: getPortalToolTitle(FEEDBACK_TOOL),
      description: buildToolDescription(FEEDBACK_TOOL),
      inputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    (report) => submitFeedback(webhook, report),
  )
}
