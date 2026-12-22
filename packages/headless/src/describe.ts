import type { HeadlessManifest } from '#headless/manifest'
import { createHeadlessMCPServer } from '#headless/server'
import {
  InMemoryTransport,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS
} from '@modelcontextprotocol/server'

/** Asks the server what a client asks on starting it, for a build to carry the answers. */
export async function describeHeadlessMCP(version: string): Promise<HeadlessManifest> {
  const unused = async () => {
    throw new Error('Describing the server opens nothing')
  }
  const { mcp, close } = createHeadlessMCPServer({
    account: { client: unused, forget: unused },
    server: 'https://atorie.invalid',
    version,
    root: process.cwd()
  })
  const [client, server] = InMemoryTransport.createLinkedPair()
  const answers = new Map<unknown, (result: never) => void>()
  client.onmessage = (message) => {
    if ('result' in message) answers.get(message.id)?.(message.result as never)
  }
  await client.start()
  await mcp.connect(server)
  const ask = <T>(id: number, method: string, params: Record<string, unknown>) =>
    new Promise<T>((resolve) => {
      answers.set(id, resolve)
      void client.send({ jsonrpc: '2.0', id, method, params })
    })
  const initialize = await ask<HeadlessManifest['initialize']>(1, 'initialize', {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'build', version }
  })
  const { tools } = await ask<Pick<HeadlessManifest, 'tools'>>(2, 'tools/list', {})
  await close()
  await mcp.close()
  return { initialize, protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS], tools }
}
