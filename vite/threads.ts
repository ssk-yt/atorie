import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'

import type { Plugin } from 'vite'

/** Where the development server reaches the threads Companion it starts (`portfor openfigma 1`). */
const DEFAULT_COMPANION_PORT = 28491
/** The page reaches the Companion through the development server here, so it works from any host. */
export const THREADS_DEV_PATH = '/__threads'

function companionPort(): number {
  const port = Number(process.env.OPENFIGMA_THREADS_PORT ?? DEFAULT_COMPANION_PORT)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('OPENFIGMA_THREADS_PORT must be an integer between 1024 and 65535')
  }
  return port
}

/**
 * Development only: starts the threads Companion (`packages/threads`) beside the dev server and
 * forwards `/__threads` to it, so a page opened from another machine (over Tailscale) still
 * reaches it while the Companion listens on 127.0.0.1 only. The token goes into the page as a
 * build constant (`threadsDevToken`), as the automation bridge's does. `OPENFIGMA_THREADS=off` leaves it out.
 */
const devToken = randomBytes(32).toString('hex')

/** The token the page gets (`__OPENFIGMA_THREADS_TOKEN__`): the dev server's Companion's, or none. */
export function threadsDevToken(command: string): string | null {
  return command === 'serve' && process.env.OPENFIGMA_THREADS !== 'off' ? devToken : null
}

export function threadsCompanionPlugin(command: string, rootDir: string): Plugin | undefined {
  const token = threadsDevToken(command)
  if (token === null) return undefined
  const port = companionPort()
  let child: ChildProcess | null = null
  return {
    name: 'openfigma:threads-companion',
    config: () => ({
      server: {
        proxy: {
          [THREADS_DEV_PATH]: { target: `ws://127.0.0.1:${port}`, ws: true, rewrite: () => '/' }
        }
      }
    }),
    configureServer(server) {
      child = spawn('bun', [resolve(rootDir, 'packages/threads/src/main.ts')], {
        cwd: rootDir,
        env: {
          ...process.env,
          OPENFIGMA_THREADS_PORT: String(port),
          OPENFIGMA_THREADS_TOKEN: token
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
