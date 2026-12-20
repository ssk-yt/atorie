import type { ServerWebSocket } from 'bun'

import { MAX_FRAME_BYTES } from './socket'

/*
 * The way in for a Companion reached from the person's other devices, as a phone, over their
 * tailnet (fork, docs/07 §9.1). Everything stays on 127.0.0.1; `tailscale serve` forwards to this
 * gate, which lets through only the person's own devices, as Tailscale says who they are, and only
 * the editor's pages. The token, which Cloud gives to their account alone, is asked for behind it.
 */

/**
 * How long a page may be silent before it counts as gone, as a phone's does once locked: less than
 * a tool call waits for its answer (20 s), so the call fails as the page left and not as too slow.
 */
const SILENT_SECONDS = 16

export const COMPANION_PATH = '/companion'
export const BRIDGE_PATH = '/bridge'
/** Where the agents' files are, beside the bridge (`automationFiles` in the app). */
const FILES_PATH = '/files/'

/**
 * Bun's own answer, taken before the MCP server starts: its HTTP library puts another in the
 * global's place, which `Bun.serve` does not know and answers 200 for, whatever its status.
 */
const PlainResponse = Response

export interface RemoteGateOptions {
  port: number
  /** The Tailscale login whose devices may come in, as `tailscale serve` names it. */
  login: string
  /** The editor's origin: no other page may connect. */
  origin: string
  /** The Companion's own socket, and the MCP server the editor joins, on 127.0.0.1. */
  companionPort: number
  bridgePort: number
}

type Passage = {
  target: string
  inner: WebSocket | null
  /** What the page sent before the inner socket was open. */
  early: (string | Uint8Array<ArrayBuffer>)[]
}

/** Opens the inner socket of a page let in, and passes what comes both ways. */
function connectInner(page: ServerWebSocket<Passage>) {
  const inner = new WebSocket(page.data.target)
  inner.binaryType = 'arraybuffer'
  page.data.inner = inner
  inner.addEventListener('open', () => {
    for (const frame of page.data.early.splice(0)) inner.send(frame)
  })
  inner.addEventListener('message', (event) => {
    const data: unknown = event.data
    if (typeof data === 'string') page.send(data)
    else if (data instanceof ArrayBuffer) page.send(new Uint8Array(data))
  })
  // The Companion's own reason goes on, as 4401 for a wrong token.
  inner.addEventListener('close', (event) =>
    page.close(event.code === 1005 || event.code === 1006 ? 1011 : event.code, event.reason)
  )
}

export function startRemoteGate(options: RemoteGateOptions): {
  port: number
  stop(): Promise<void>
} {
  const targets = new Map([
    [COMPANION_PATH, `ws://127.0.0.1:${options.companionPort}`],
    [BRIDGE_PATH, `ws://127.0.0.1:${options.bridgePort}`]
  ])
  const allowed = (request: Request) =>
    request.headers.get('Tailscale-User-Login') === options.login &&
    request.headers.get('Origin') === options.origin

  const server = Bun.serve<Passage>({
    hostname: '127.0.0.1',
    port: options.port,
    async fetch(request, server) {
      if (!allowed(request)) return new PlainResponse('Forbidden', { status: 403 })
      const { pathname, search } = new URL(request.url)
      const target = targets.get(pathname)
      if (target) {
        if (server.upgrade(request, { data: { target, inner: null, early: [] } })) return undefined
        return new PlainResponse('Atorie threads Companion', { status: 426 })
      }
      if (!pathname.startsWith(FILES_PATH)) return new PlainResponse('Not found', { status: 404 })
      const headers = new Headers(request.headers)
      headers.delete('Host')
      return fetch(`http://127.0.0.1:${options.bridgePort}${pathname}${search}`, {
        method: request.method,
        headers,
        body: request.body,
        redirect: 'manual'
      })
    },
    websocket: {
      maxPayloadLength: MAX_FRAME_BYTES,
      idleTimeout: SILENT_SECONDS,
      sendPings: true,
      open: connectInner,
      message(page, message) {
        const frame = typeof message === 'string' ? message : new Uint8Array(message)
        const { inner, early } = page.data
        if (inner?.readyState === WebSocket.OPEN) inner.send(frame)
        else early.push(frame)
      },
      close: (page) => page.data.inner?.close()
    }
  })
  return { port: server.port ?? 0, stop: () => server.stop(true) }
}
