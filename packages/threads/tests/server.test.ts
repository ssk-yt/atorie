import { afterEach, describe, expect, test } from 'bun:test'
import { hostname } from 'node:os'

import { createCompanion } from '#threads/companion'
import { helloResultSchema } from '#threads/protocol/hello/schema'
import { PROTOCOL_VERSION } from '#threads/protocol/schema'
import { MAX_FRAME_BYTES, startCompanionServer, type CompanionServer } from '#threads/server/socket'
import * as v from 'valibot'

const TOKEN = 'test-token'
const NO_CLI = { found: false, loggedIn: false }
let server: CompanionServer | null = null

afterEach(async () => {
  await server?.stop()
  server = null
})

function start() {
  server = startCompanionServer({
    token: TOKEN,
    methods: createCompanion({
      detectCLIs: async () => ({
        claude: { found: true, version: '2.1.328', loggedIn: true, plan: 'max' },
        codex: NO_CLI
      })
    }).methods
  })
  return server.port
}

/** Opens a socket and collects every frame it receives. */
async function open(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`)
  const frames: unknown[] = []
  const waiters: (() => void)[] = []
  socket.addEventListener('message', (event) => {
    frames.push(JSON.parse(String(event.data)))
    for (const wake of waiters.splice(0)) wake()
  })
  const closed = new Promise<number>((resolve) => {
    socket.addEventListener('close', (event) => resolve(event.code))
  })
  await new Promise((resolve) => {
    socket.addEventListener('open', resolve)
  })
  async function next(): Promise<unknown> {
    while (frames.length === 0) {
      await new Promise<void>((resolve) => {
        waiters.push(resolve)
      })
    }
    return frames.shift()
  }
  return { socket, next, closed }
}

describe('Companion socket', () => {
  test('closes a connection whose first frame has the wrong token', async () => {
    const { socket, closed } = await open(start())
    socket.send(JSON.stringify({ type: 'register', token: 'wrong' }))
    expect(await closed).toBe(4401)
  })

  test('closes a connection that skips registering', async () => {
    const { socket, closed } = await open(start())
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'companion.hello', params: {} }))
    expect(await closed).toBe(4401)
  })

  test('answers companion.hello after registering', async () => {
    const { socket, next } = await open(start())
    socket.send(JSON.stringify({ type: 'register', token: TOKEN }))
    expect(await next()).toEqual({ type: 'registered' })
    socket.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'companion.hello',
        params: {
          protocol: PROTOCOL_VERSION,
          appVersion: 'test',
          peerId: 'p1',
          userName: 'sskyt',
          documentIds: []
        }
      })
    )
    expect(await next()).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocol: PROTOCOL_VERSION,
        companionVersion: '0.0.0',
        clis: {
          claude: { found: true, version: '2.1.328', loggedIn: true, plan: 'max' },
          codex: NO_CLI
        },
        limits: { maxParallel: 3, maxFrameBytes: MAX_FRAME_BYTES },
        machine: hostname(),
        platform: process.platform
      }
    })
  })

  test('refuses a different protocol version with -32011', async () => {
    const { socket, next } = await open(start())
    socket.send(JSON.stringify({ type: 'register', token: TOKEN }))
    await next()
    socket.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'companion.hello',
        params: {
          protocol: PROTOCOL_VERSION + 1,
          appVersion: 'test',
          peerId: 'p1',
          userName: 'sskyt',
          documentIds: []
        }
      })
    )
    expect(await next()).toMatchObject({ id: 2, error: { code: -32011 } })
  })

  test('answers invalid params and unknown methods with errors and keeps the socket open', async () => {
    const { socket, next } = await open(start())
    socket.send(JSON.stringify({ type: 'register', token: TOKEN }))
    await next()
    socket.send(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'companion.hello',
        params: { protocol: 'one' }
      })
    )
    expect(await next()).toMatchObject({ id: 3, error: { code: -32602 } })
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'nope' }))
    expect(await next()).toMatchObject({ id: 4, error: { code: -32601 } })
    socket.send('not json')
    expect(await next()).toMatchObject({ id: null, error: { code: -32700 } })
  })
})

describe('companion.useEditor', () => {
  const call = (options: Parameters<typeof createCompanion>[0], params: unknown) => {
    const method = createCompanion(options).methods.get('companion.useEditor')
    if (!method) throw new Error('no companion.useEditor')
    return method(params, null as never)
  }
  const EDITOR = { mcpUrl: 'https://editor.example:28492/__mcp/mcp', mcpToken: 'token' }

  test('a Companion started without an MCP server takes the editor’s', async () => {
    expect(await call({}, EDITOR)).toEqual({ using: 'editor' })
  })

  test('a Companion started with its own keeps it', async () => {
    const own = { mcp: { url: 'http://127.0.0.1:7600/mcp', token: null } }
    expect(await call(own, EDITOR)).toEqual({ using: 'own' })
  })

  test('an address that is not a URL is refused', () => {
    expect(() => call({}, { mcpUrl: 'not a url', mcpToken: null })).toThrow('Invalid params')
  })
})

describe('a Companion that serves the editor’s MCP tools itself', () => {
  const served = {
    mcp: { url: 'http://127.0.0.1:40123/mcp', token: 'a'.repeat(64) },
    bridge: { url: 'ws://127.0.0.1:40123', token: 'a'.repeat(64) }
  }
  const HELLO = {
    protocol: PROTOCOL_VERSION,
    appVersion: '0',
    peerId: 'p',
    userName: 'u',
    documentIds: []
  }
  const EDITOR = { mcpUrl: 'https://editor.example:28492/__mcp/mcp', mcpToken: 'token' }
  const methods = (options: Parameters<typeof createCompanion>[0]) => {
    const { methods: all } = createCompanion({
      detectCLIs: async () => ({
        claude: { found: true, loggedIn: true },
        codex: { found: false, loggedIn: false }
      }),
      ...options
    })
    return (name: string, params: unknown) => {
      const method = all.get(name)
      if (!method) throw new Error(`no ${name}`)
      return method(params, { id: 1 } as never)
    }
  }

  test('says where an editor joins it, and an editor that does edits through it', async () => {
    const call = methods({ served })
    expect(v.parse(helloResultSchema, await call('companion.hello', HELLO)).bridge).toEqual(
      served.bridge
    )
    expect(await call('companion.useBridge', {})).toEqual({ using: 'bridge' })
  })

  test('an editor with an MCP server of its own still names it', async () => {
    const call = methods({ served })
    expect(await call('companion.useEditor', EDITOR)).toEqual({ using: 'editor' })
    // Another editor, opened from the web, takes the Companion's back.
    expect(await call('companion.useBridge', {})).toEqual({ using: 'bridge' })
  })

  test('one that serves none has no bridge to use', async () => {
    const call = methods({})
    expect(v.parse(helloResultSchema, await call('companion.hello', HELLO)).bridge).toBeUndefined()
    expect(() => call('companion.useBridge', {})).toThrow('No bridge to use')
  })
})
