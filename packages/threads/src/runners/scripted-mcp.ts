import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

import type { HTTPServer } from './types'

/** The prefix Claude Code puts on the OpenPencil MCP server's tools. */
const OPENPENCIL_PREFIX = 'mcp__openpencil__'

/**
 * Calls an OpenPencil tool on the thread's MCP server, as Claude Code would, for a scripted step
 * that gives no result of its own: the stand-in agent then edits the document for real. Answers
 * the tool's text, and whether it failed.
 */
export async function callOpenPencilTool(
  mcp: HTTPServer,
  tool: string,
  input: Record<string, unknown>,
  callId: string
): Promise<{ ok: boolean; text: string }> {
  const client = new Client({ name: 'atorie-scripted', version: '0.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(mcp.url), {
    requestInit: { headers: mcp.headers }
  })
  try {
    await client.connect(transport)
    const result = await client.callTool({
      name: tool.startsWith(OPENPENCIL_PREFIX) ? tool.slice(OPENPENCIL_PREFIX.length) : tool,
      arguments: input,
      _meta: { 'claudecode/toolUseId': callId }
    })
    const content = Array.isArray(result.content) ? result.content : []
    const text = content.map((block) => ('text' in block ? String(block.text) : '')).join('')
    return { ok: result.isError !== true, text }
  } catch (error) {
    return { ok: false, text: String(error) }
  } finally {
    // The server keeps a session until it is ended, and holds only so many.
    await transport.terminateSession().catch(() => undefined)
    await client.close().catch(() => undefined)
  }
}
