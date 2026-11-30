import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'

import type { Plugin } from 'vite'

import { localAutomationRoute, localAutomationToken } from './automation'

/** Where the development server reaches the threads Companion it starts (`portfor openfigma 1`, the port key kept from before the rename). */
const DEFAULT_COMPANION_PORT = 28491
/** The page reaches the Companion through the development server here, so it works from any host. */
export const THREADS_DEV_PATH = '/__threads'
/** And the OpenPencil MCP server's bridge here, when the page is opened from another machine. */
export const MCP_DEV_PATH = '/__mcp'

/**
 * Where the page is opened from another machine in development, such as over Tailscale
 * (`https://host.tailnet.ts.net:28492`). Upstream's bridge expects the page on this machine
 * (`ws://127.0.0.1:7600`, allowed for `http://localhost:1420`); with this set, the page reaches
 * the MCP server through the development server instead, at the same origin.
 */
function publicDevOrigin(): string | null {
  const origin = process.env.ATORIE_DEV_PUBLIC_ORIGIN
  if (!origin) return null
  const url = new URL(origin)
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('ATORIE_DEV_PUBLIC_ORIGIN must be an HTTP(S) origin')
  }
  return origin
}

/** The automation route upstream computes, moved behind the dev server for a public origin. */
export function devAutomationRouteFor<T extends { browserURL: string; httpPort: number }>(
  route: (host: string | undefined) => T,
  host: string | undefined
): T {
  const origin = publicDevOrigin()
  if (!origin) return route(host)
  // Upstream reads the allowed origin from here when it makes the route.
  process.env.OPENPENCIL_DEV_ORIGIN = origin
  const made = route(host)
  return { ...made, browserURL: `${origin.replace(/^http/, 'ws')}${MCP_DEV_PATH}` }
}

function companionPort(): number {
  const port = Number(process.env.ATORIE_THREADS_PORT ?? DEFAULT_COMPANION_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('ATORIE_THREADS_PORT must be an integer between 1024 and 65535')
  }
  return port
}

/**
 * Development only: starts the threads Companion (`packages/threads`) beside the dev server and
 * forwards `/__threads` to it, so a page opened from another machine (over Tailscale) still
 * reaches it while the Companion listens on 127.0.0.1 only. The token goes into the page as a
 * build constant (`threadsDevToken`), as the automation bridge's does. `ATORIE_THREADS=off` leaves it out.
 */
const devToken = randomBytes(32).toString('hex')

/** The token the page gets (`__ATORIE_THREADS_TOKEN__`): the dev server's Companion's, or none. */
export function threadsDevToken(command: string): string | null {
  return command === 'serve' && process.env.ATORIE_THREADS !== 'off' ? devToken : null
}

/** The MCP server's bridge and HTTP routes behind the dev server, when the page is remote. */
function mcpProxy(host: string | undefined) {
  if (!publicDevOrigin()) return {}
  const { httpPort } = localAutomationRoute(host)
  return {
    [MCP_DEV_PATH]: {
      target: `http://127.0.0.1:${httpPort}`,
      ws: true,
      rewrite: (path: string) => path.slice(MCP_DEV_PATH.length) || '/'
    }
  }
}

export function threadsCompanionPlugin(
  command: string,
  rootDir: string,
  host: string | undefined
): Plugin | undefined {
  const token = threadsDevToken(command)
  if (token === null) return undefined
  const port = companionPort()
  let child: ChildProcess | null = null
  return {
    name: 'atorie:threads-companion',
    config: () => ({
      server: {
        proxy: {
          [THREADS_DEV_PATH]: { target: `ws://127.0.0.1:${port}`, ws: true, rewrite: () => '/' },
          ...mcpProxy(host)
        }
      }
    }),
    configureServer(server) {
      child = spawn('bun', [resolve(rootDir, 'packages/threads/src/main.ts')], {
        cwd: rootDir,
        env: {
          ...process.env,
          ATORIE_THREADS_PORT: String(port),
          ATORIE_THREADS_TOKEN: token,
          // The agents edit through the MCP server the dev server starts (vite/automation.ts).
          ATORIE_MCP_URL: `http://127.0.0.1:${localAutomationRoute(host).httpPort}/mcp`,
          ATORIE_MCP_TOKEN: localAutomationToken(command) ?? ''
        },
        stdio: ['ignore', 'ignore', 'inherit']
      })
      child.on('exit', (code) => {
        if (code) server.config.logger.warn(`[threads] Companion exited with code ${code}`)
        child = null
      })
      server.httpServer?.on('close', () => child?.kill())
    }
  }
}
