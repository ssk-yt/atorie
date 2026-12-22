import { realpath } from 'node:fs/promises'
import { connect, createServer, type Socket } from 'node:net'
import { extname, isAbsolute, join, relative } from 'node:path'

import { errorMessage } from '@open-pencil/std/errors'
import { SECOND_MS } from '@open-pencil/std/timing'

import { resolveHost, type Resolved } from './addresses'

/**
 * The host a thread's browser finds its working folder under, so a page the agent saved (a
 * claude.ai artifact) opens like any other, without the browser reading files.
 */
export const FILES_HOST = 'files.atorie.internal'

const HEAD_END = '\r\n\r\n'
const MAX_HEAD_BYTES = 64 * 1024
const CONNECT_MS = 10 * SECOND_MS

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

export interface BrowserProxy {
  port: number
  close(): Promise<void>
}

/** `host:port`, as local addresses the person let the thread open are kept. */
export function hostKey(url: URL): string {
  return `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`
}

function answer(socket: Socket, status: string, type: string, body: string | Uint8Array) {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
  socket.write(
    `HTTP/1.1 ${status}\r\nContent-Type: ${type}\r\nContent-Length: ${bytes.byteLength}\r\n` +
      `Cache-Control: no-store\r\nConnection: close${HEAD_END}`
  )
  socket.end(bytes)
}

const refuse = (socket: Socket, status: string, why: string) =>
  answer(socket, status, 'text/plain; charset=utf-8', why)

/** A file of the thread's working folder, or null when there is none there by that path. */
async function fileIn(root: string, pathname: string): Promise<string | null> {
  try {
    const folder = await realpath(root)
    const path = await realpath(join(folder, decodeURIComponent(pathname)))
    const from = relative(folder, path)
    return from.startsWith('..') || isAbsolute(from) ? null : path
  } catch {
    return null
  }
}

async function serveFile(client: Socket, root: string, method: string, pathname: string) {
  if (method !== 'GET')
    return refuse(client, '405 Method Not Allowed', 'Files are only read, over http.')
  const path = await fileIn(root, pathname)
  const file = path ? Bun.file(path) : null
  if (!path || !file || !(await file.exists()))
    return refuse(client, '404 Not Found', `No file ${pathname} in the working folder.`)
  const type = CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream'
  return answer(client, '200 OK', type, await file.bytes())
}

/** Connects to the first address that answers, already checked, so the name is not looked up again. */
async function reach(addresses: string[], port: number): Promise<Socket> {
  let failure: unknown = new Error('no address')
  for (const host of addresses) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = connect({ host, port })
        const timer = setTimeout(() => socket.destroy(new Error('timed out')), CONNECT_MS)
        socket.once('connect', () => {
          clearTimeout(timer)
          socket.off('error', reject)
          resolve(socket)
        })
        socket.once('error', reject)
        socket.once('close', () => {
          clearTimeout(timer)
          reject(new Error('closed'))
        })
      })
    } catch (error) {
      failure = error
    }
  }
  throw failure
}

/** The request as the site itself takes it: its path alone, and one request per connection. */
function forwarded(method: string, url: URL, version: string, headers: string[]): string {
  const kept = headers.filter((line) => !/^(?:proxy-[\w-]+|connection|keep-alive):/i.test(line))
  return [
    `${method} ${url.pathname}${url.search} ${version}`,
    ...kept,
    `Connection: close${HEAD_END}`
  ].join('\r\n')
}

/**
 * What a thread's browser reaches the web through. Every page, redirect, script and frame passes
 * here, so this is where addresses on this machine and its network are refused unless the person
 * let the thread open them: a page must not lead the agent to the services running beside it.
 */
export function startBrowserProxy(options: {
  /** The thread's working folder, served at `FILES_HOST`. */
  root: string
  /** Whether the person let the thread open this local `host:port`. */
  allowed(key: string): boolean
  /** Looks hosts up; tests give their own. */
  resolve?: (host: string) => Promise<Resolved>
}): Promise<BrowserProxy> {
  const resolveName = options.resolve ?? resolveHost
  const sockets = new Set<Socket>()
  const track = (socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    // A connection either side drops is ordinary on the web.
    socket.on('error', () => socket.destroy())
  }

  async function handle(client: Socket, head: string, rest: Uint8Array) {
    const [line = '', ...headers] = head.split('\r\n')
    const [method = '', target = '', version = 'HTTP/1.1'] = line.split(' ')
    const tunnel = method === 'CONNECT'
    const url = URL.parse(tunnel ? `https://${target}` : target)
    // Only what a browser sends a proxy: anything else reached this port by mistake or by craft.
    if (!url || (!tunnel && url.protocol !== 'http:'))
      return refuse(client, '400 Bad Request', 'This is a proxy.')
    if (url.hostname === FILES_HOST)
      return serveFile(client, options.root, tunnel ? '' : method, url.pathname)
    const key = hostKey(url)
    let site: Socket
    try {
      const { addresses, local } = await resolveName(url.hostname)
      if (local && !options.allowed(key))
        return refuse(
          client,
          '403 Forbidden',
          `${key} is on this computer or its network. Open it with agent_browser_open, which asks the person first.`
        )
      site = await reach(addresses, Number(key.slice(key.lastIndexOf(':') + 1)))
    } catch (error) {
      return refuse(client, '502 Bad Gateway', `Could not reach ${key}: ${errorMessage(error)}`)
    }
    track(site)
    if (client.destroyed) return void site.destroy()
    client.once('close', () => site.destroy())
    site.once('close', () => client.destroySoon())
    if (tunnel) client.write(`HTTP/1.1 200 Connection Established${HEAD_END}`)
    else site.write(forwarded(method, url, version, headers))
    if (rest.byteLength > 0) site.write(rest)
    client.pipe(site)
    site.pipe(client)
  }

  const server = createServer((client) => {
    track(client)
    let received = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk])
      const end = received.indexOf(HEAD_END)
      if (end === -1) {
        if (received.byteLength > MAX_HEAD_BYTES) client.destroy()
        return
      }
      client.off('data', onData)
      client.pause()
      const rest = received.subarray(end + HEAD_END.length)
      void handle(client, received.toString('latin1', 0, end), rest).catch(() => client.destroy())
    }
    client.on('data', onData)
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('no port'))
      resolve({
        port: address.port,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy()
            server.close(() => done())
          })
      })
    })
  })
}
