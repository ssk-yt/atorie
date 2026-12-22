import { afterEach, describe, expect, test } from 'bun:test'

import { createCompanion } from '#threads/companion'
import { helloResultSchema } from '#threads/protocol/hello/schema'
import { BRIDGE_PATH, startRemoteGate } from '#threads/server/remote-gate'
import { startCompanionServer } from '#threads/server/socket'
import * as v from 'valibot'

const TOKEN = 'a'.repeat(64)
const LOGIN = 'someone@github'
const ORIGIN = 'https://editor.example'
const stops: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

/** A Companion behind its gate, with a stand-in for the MCP server's files. */
function start() {
  const companion = startCompanionServer({ token: TOKEN, methods: createCompanion().methods })
  const files = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => new Response(`${new URL(request.url).pathname} for ${request.method}`)
  })
  const gate = startRemoteGate({
    port: 0,
    login: LOGIN,
    origin: ORIGIN,
    companionPort: companion.port,
    bridgePort: files.port ?? 0
  })
  stops.push(gate.stop, companion.stop, () => files.stop(true))
  return gate.port
}

const ALLOWED = { 'Tailscale-User-Login': LOGIN, Origin: ORIGIN }

/** Opens the Companion's socket through the gate, and says what came of the first frame sent. */
function register(port: number, headers: Record<string, string>, token = TOKEN) {
  return new Promise<string>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/companion`, { headers })
    socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'register', token })))
    socket.addEventListener('message', (event) => {
      resolve(String(event.data))
      socket.close()
    })
    socket.addEventListener('close', (event) => resolve(`closed ${event.code}`))
    socket.addEventListener('error', () => resolve('refused'))
  })
}

describe('a Companion reached from another device', () => {
  test('lets in the person’s own devices, from the editor, with the token', async () => {
    const port = start()
    expect(await register(port, ALLOWED)).toBe('{"type":"registered"}')
    expect(await register(port, ALLOWED, 'b'.repeat(64))).toBe('closed 4401')
  })

  test('refuses another login, none, and another page, before the Companion hears of it', async () => {
    const port = start()
    const refused: Record<string, string>[] = [
      { ...ALLOWED, 'Tailscale-User-Login': 'other@github' },
      { Origin: ORIGIN },
      { 'Tailscale-User-Login': LOGIN },
      { ...ALLOWED, Origin: 'https://elsewhere.example' }
    ]
    for (const headers of refused) expect(await register(port, headers)).not.toContain('registered')
  })

  test('passes the agents’ files, and nothing else of the MCP server', async () => {
    const port = start()
    const get = (path: string, headers: Record<string, string> = ALLOWED) =>
      fetch(`http://127.0.0.1:${port}${path}`, { headers })
    expect(await (await get('/files/a.png')).text()).toBe('/files/a.png for GET')
    expect((await get('/files/a.png', { Origin: ORIGIN })).status).toBe(403)
    expect((await get('/mcp')).status).toBe(404)
  })

  test('still refuses once an HTTP library put its own Response in the global’s place', async () => {
    const port = start()
    const own = globalThis.Response
    // Not a class `Bun.serve` knows, as the library's is not.
    Reflect.set(globalThis, 'Response', Map)
    const status = await fetch(`http://127.0.0.1:${port}/companion`).then((answer) => answer.status)
    globalThis.Response = own
    expect(status).toBe(403)
  })

  test('the editor takes the bridge behind the gate, and no other address off this machine', () => {
    const { bridge } = helloResultSchema.entries
    const takes = (url: string) => v.is(bridge, { url, token: TOKEN })
    expect(takes('ws://127.0.0.1:40123')).toBe(true)
    expect(takes(`wss://machine.tailnet.ts.net:23730${BRIDGE_PATH}`)).toBe(true)
    expect(takes(`ws://machine.tailnet.ts.net:23730${BRIDGE_PATH}`)).toBe(false)
    expect(takes('wss://machine.tailnet.ts.net:23730/elsewhere')).toBe(false)
  })
})
