import { describe, expect, test, afterEach } from 'bun:test'
import { createServer, type Server } from 'node:http'

import * as v from 'valibot'
import { WebSocket, WebSocketServer } from 'ws'

import { createMCPAccess } from '#mcp/auth'
import { createBrowserRPCBridge } from '#mcp/browser-rpc'

/*
 * A call for a chat the page it went to does not have (fork): the page says so (`elsewhere`),
 * and the bridge asks the other open pages before the agent sees an error. The page in front
 * when an agent's session starts need not be the one its thread is open in.
 */

const AUTH_TOKEN = 'test-bridge-token'

/**
 * Create a temporary WebSocket server.
 */
function createWsServer(): Promise<{
  httpServer: Server
  wss: WebSocketServer
  url: string
}> {
  return new Promise((resolve, reject) => {
    const httpServer = createServer()
    const wss = new WebSocketServer({ noServer: true })

    httpServer.on('upgrade', (request, socket, head) => {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request)
      })
    })

    httpServer.listen(0, '127.0.0.1', () => {
      const addr = httpServer.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({ httpServer, wss, url: `ws://127.0.0.1:${port}` })
    })
    httpServer.on('error', reject)
  })
}

/**
 * Connect a WebSocket client.
 */
function connectClient(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
  })
}

/**
 * Set up a connected pair: one client-side WS and one server-side WS.
 *
 * IMPORTANT: The 'connection' handler is registered BEFORE the client
 * connects, because wss emits 'connection' during the upgrade handshake
 * (before the client receives its 'open' event). Any code that awaits
 * connectClient() first and then registers the connection handler will
 * miss the event.
 */
async function setupWsPair(): Promise<{
  serverWs: WebSocket
  clientWs: WebSocket
  wss: WebSocketServer
  httpServer: Server
}> {
  const srv = await createWsServer()

  const serverWsPromise = new Promise<WebSocket>((resolve) => {
    srv.wss.on('connection', resolve)
  })

  const clientWs = await connectClient(srv.url)
  const serverWs = await serverWsPromise

  return { serverWs, clientWs, wss: srv.wss, httpServer: srv.httpServer }
}

/**
 * Register a server-side WebSocket as the browser on the bridge.
 * Mirrors the wiring in server.ts -> wireConnectionHandling.
 *
 * Bridge handleConnection sends { type: 'register', token } through the
 * server-side WS to the browser. We receive it on the client side and
 * echo it back through the same WS pair.
 */
async function registerBrowser(
  serverWs: WebSocket,
  clientWs: WebSocket,
  bridge: ReturnType<typeof createBrowserRPCBridge>
): Promise<void> {
  // Wire message + close handlers the same way server.ts does
  serverWs.on('message', (raw: Buffer) => {
    const data = Buffer.from(raw as Buffer).toString('utf-8')
    bridge.handleMessage(data, serverWs)
  })
  serverWs.on('close', () => bridge.handleClose(serverWs))

  // Bridge sends register prompt to the client (token is null for security)
  bridge.handleConnection(serverWs)

  // Client receives the register prompt
  const raw: Buffer = await new Promise<Buffer>((resolve) => {
    clientWs.once('message', resolve)
  })
  const msg = JSON.parse(raw.toString())
  expect(msg.type).toBe('register')

  // The browser app sends the register message with the known token.
  // It gets the token from the discovery file or Vite env, not from the prompt.
  clientWs.send(JSON.stringify({ type: 'register', token: AUTH_TOKEN }))

  // Wait for the bridge to process the register message by observing
  // the onConnectionChange callback (isConnected becomes true).
  // Use a one-shot polling approach to avoid the no-multiple-resolved
  // lint rule that flags setInterval-based resolve patterns.
  for (let i = 0; i < 200; i++) {
    if (bridge.isConnected()) break
    await new Promise<void>((r) => {
      setTimeout(r, 5)
    })
  }
  expect(bridge.isConnected()).toBe(true)
}

/** A tool call from MCP session `session`, as the server forwards it to the app. */
function sessionCall(session: string) {
  return { command: 'tool', args: { name: 'get_selection', agent: { session, kind: 'mcp' } } }
}

/** Has the app page `clientWs` answer every request with its name. */
function answerAs(clientWs: WebSocket, page: string) {
  clientWs.on('message', (raw: Buffer) => {
    const msg = JSON.parse(raw.toString())
    if (msg.type === 'request') {
      clientWs.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, page }))
    }
  })
}

/** The app page `clientWs` comes to the front, as it does when it gains focus. */
async function sayFront(clientWs: WebSocket) {
  clientWs.send(JSON.stringify({ type: 'front' }))
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 20)
  })
}

const requestSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({ type: v.literal('request'), id: v.string() })
)

/** The page `clientWs` says of every call that the chat is not one of its own; counts them. */
function answerElsewhere(clientWs: WebSocket): { asked: number } {
  const count = { asked: 0 }
  clientWs.on('message', (data) => {
    const msg = v.safeParse(requestSchema, data.toString())
    if (!msg.success) return
    count.asked += 1
    clientWs.send(
      JSON.stringify({
        type: 'response',
        id: msg.output.id,
        ok: false,
        error: 'The chat is closed',
        elsewhere: true
      })
    )
  })
  return count
}

describe('a call for a chat another page has', () => {
  const servers: { httpServer: Server; wss: WebSocketServer }[] = []

  afterEach(() => {
    for (const s of servers) {
      s.wss.close()
      s.httpServer.close()
    }
    servers.length = 0
  })

  async function page() {
    const pair = await setupWsPair()
    servers.push(pair)
    return pair
  }

  test('goes on from the page in front to the one that has it, which keeps the session', async () => {
    const pairA = await page()
    const pairB = await page()
    const bridge = createBrowserRPCBridge({
      access: createMCPAccess(AUTH_TOKEN, null),
      onConnectionChange: () => undefined
    })
    await registerBrowser(pairA.serverWs, pairA.clientWs, bridge)
    await registerBrowser(pairB.serverWs, pairB.clientWs, bridge)
    answerAs(pairA.clientWs, 'A')
    const elsewhere = answerElsewhere(pairB.clientWs)
    await sayFront(pairB.clientWs)

    expect(await bridge.sendRPC(sessionCall('thread'))).toMatchObject({ page: 'A' })
    expect(await bridge.sendRPC(sessionCall('thread'))).toMatchObject({ page: 'A' })
    expect(elsewhere.asked).toBe(1)
  })

  test('fails with what the page said when no open page has it', async () => {
    const pairA = await page()
    const pairB = await page()
    const bridge = createBrowserRPCBridge({
      access: createMCPAccess(AUTH_TOKEN, null),
      onConnectionChange: () => undefined
    })
    await registerBrowser(pairA.serverWs, pairA.clientWs, bridge)
    await registerBrowser(pairB.serverWs, pairB.clientWs, bridge)
    const first = answerElsewhere(pairA.clientWs)
    const second = answerElsewhere(pairB.clientWs)

    await expect(bridge.sendRPC(sessionCall('thread'))).rejects.toThrow('The chat is closed')
    expect([first.asked, second.asked]).toEqual([1, 1])
  })
})
