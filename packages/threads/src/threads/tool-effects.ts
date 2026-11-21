import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

/**
 * The OpenPencil tools that only read, by bare name, as the MCP server marks them
 * (`readOnlyHint`). The permission modes let these through without asking (03 §1.5). Null when
 * the server cannot be reached; the modes then fall back to tool names.
 */
export async function readOnlyTools(mcp: {
  url: string
  token: string | null
}): Promise<Set<string> | null> {
  const client = new Client({ name: 'openfigma-threads', version: '0.0.0' })
  const headers: Record<string, string> = {}
  if (mcp.token) headers.Authorization = `Bearer ${mcp.token}`
  const transport = new StreamableHTTPClientTransport(new URL(mcp.url), {
    requestInit: { headers }
  })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    return new Set(
      tools.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name)
    )
  } catch {
    return null
  } finally {
    await transport.terminateSession().catch(() => undefined)
    await client.close().catch(() => undefined)
  }
}

/**
 * Asks the server once and keeps the answer; asks again after a failure, or once the server is
 * another (an app tells a Companion started without one where its editor's server is).
 */
export function cachedReadOnlyTools(mcp: () => { url: string; token: string | null } | null) {
  let known: Promise<Set<string> | null> | null = null
  let askedOf: string | null = null
  return async (): Promise<Set<string> | null> => {
    const server = mcp()
    if (!server) return null
    if (askedOf !== server.url) known = null
    askedOf = server.url
    known ??= readOnlyTools(server)
    const tools = await known
    if (!tools) known = null
    return tools
  }
}
