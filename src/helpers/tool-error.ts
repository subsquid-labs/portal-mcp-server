import type { CallToolResult } from '@modelcontextprotocol/server'

import { gitCommit, npmVersion } from '../version.js'
import { describeToolError } from './errors.js'
import { getToolContract } from './tool-ux.js'
import { UNTRUSTED_FIELDS } from './untrusted-text.js'

export interface FormatToolErrorOptions {
  cursor?: string
}

/**
 * Convert expected handler failures into a stable MCP tool result. Protocol
 * validation and transport failures remain JSON-RPC errors outside handlers.
 */
export function formatToolError(error: unknown, toolName: string, options?: FormatToolErrorOptions): CallToolResult {
  const descriptor = describeToolError(error)
  const suggestions = descriptor.suggestions.slice(0, 4)
  const retryCursor =
    descriptor.retryable && typeof options?.cursor === 'string' && options.cursor.trim().length > 0
      ? options.cursor
      : undefined
  const actions: Record<string, unknown>[] = [
    ...(retryCursor
      ? [
          {
            label: 'Retry this page with the same cursor',
            intent: 'continue',
            target: '_pagination.retry_cursor',
            executable: true,
            tool: toolName,
            arguments: { cursor: retryCursor },
            cursor_path: '_pagination.retry_cursor',
          },
        ]
      : []),
    ...suggestions.map((label) => ({ label, executable: false })),
  ]
  const payload: Record<string, unknown> = {
    error: {
      code: descriptor.code,
      origin: descriptor.origin,
      summary: descriptor.summary,
      retryable: descriptor.retryable,
      ...(descriptor.retryAfterMs !== undefined ? { retry_after_ms: descriptor.retryAfterMs } : {}),
      suggestions,
    },
    next_steps: {
      actions,
    },
    _pagination: {
      kind: 'not_applicable',
      ...(retryCursor ? { retry_cursor: retryCursor } : {}),
    },
    _ordering: { kind: 'not_applicable' },
    _freshness: { kind: 'not_applicable' },
    _coverage: { kind: 'not_applicable', result_complete: false },
    _execution: { kind: 'failed', source: 'portal_mcp', tool: toolName },
    _server: { name: 'SQD', version: npmVersion, commit: gitCommit },
    _llm: {
      primary_path: 'error',
      safe_to_retry: descriptor.retryable,
    },
  }

  const toolContract = getToolContract(toolName)
  if (toolContract) payload._tool_contract = { ...toolContract, untrusted_fields: UNTRUSTED_FIELDS }

  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  }
}
