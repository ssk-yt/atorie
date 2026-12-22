import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir, totalmem } from 'node:os'
import { join } from 'node:path'

import * as v from 'valibot'

import { errorMessage } from '@open-pencil/std/errors'
import { MINUTE_MS } from '@open-pencil/std/timing'

import { resolveHost } from './addresses'
import { downloadBrowser, findBrowser } from './install'
import { FILES_HOST, hostKey, startBrowserProxy, type BrowserProxy } from './proxy'

/** The prefix Claude Code gives agent-browser's MCP tools, as the threads name its server. */
export const BROWSER_SERVER = 'browser'
export const BROWSER_PREFIX = `mcp__${BROWSER_SERVER}__agent_browser_`

/**
 * What a thread's agent may do in its browser: look at pages. `read` is not among them, because it
 * fetches an address by itself, past the proxy.
 */
const TOOLS = new Set([
  'open',
  'snapshot',
  'screenshot',
  'eval',
  'get_text',
  'get_url',
  'get_title',
  'click',
  'scroll',
  'wait_ms',
  'wait_for_selector',
  'wait_for_text',
  'wait_for_load',
  'back',
  'forward',
  'reload',
  'set_viewport',
  'set_device',
  'set_media',
  'tab_list',
  'tab_switch',
  'close'
])
/** The rest of what the server offers, kept out of the agent's context. */
const UNUSED =
  'tools_profiles read fill type press check uncheck select flow_list flow_run flow_steps flow_save ' +
  'set_geo device tap swipe keydown keyup keyboard_type keyboard_insert_text ' +
  'mouse_move mouse_down mouse_up mouse_wheel tab_new tab_close tab_keep ' +
  'window_new frame_switch frame_main dialog_status dialog_accept dialog_dismiss'
export const UNUSED_BROWSER_TOOLS = UNUSED.split(' ').map((tool) => BROWSER_PREFIX + tool)

/** Not a tool: what the person is asked about when there is no browser to open a page with. */
export const BROWSER_INSTALL = `${BROWSER_PREFIX}install`

/** Inputs that would leave the thread's own browser or change how it is started. */
const FIXED_INPUTS = new Set([
  'session',
  'extraArgs',
  'allowedDomains',
  'capture',
  'headed',
  'relaunch',
  'restore',
  'webgpu',
  'webmcp',
  'screenshotDir',
  'path'
])

/** A browser nobody used for this long closes, and the next call opens another. */
const IDLE_MS = 5 * MINUTE_MS
/** One browser takes up to about 1 GB, so a small machine has fewer at once. */
const SMALL_MACHINE_BYTES = 12 * 1024 ** 3
const defaultLimit = () => (totalmem() < SMALL_MACHINE_BYTES ? 2 : 4)

/** An MCP server the CLI starts beside itself. */
export interface LocalServer {
  command: string
  args: string[]
  env: Record<string, string>
}

export type BrowserVerdict =
  | { behavior: 'allow'; input: Record<string, unknown> }
  | { behavior: 'deny'; message: string }
  /** Ask the person, about `tool`; once they allow it, `granted`, and decide the call again. */
  | {
      behavior: 'ask'
      tool: string
      input: Record<string, unknown>
      granted(): void | Promise<void>
    }

export interface ThreadBrowser {
  server: LocalServer
  /** What a call of one of the browser's tools may do, by its name after `BROWSER_PREFIX`. */
  decide(tool: string, input: Record<string, unknown>): Promise<BrowserVerdict>
  close(): Promise<void>
}

/** The address an agent wrote, with `http` for a local one written without a scheme. */
export function pageURL(text: string): URL | null {
  const trimmed = text.trim()
  if (/^https?:\/\//i.test(trimmed)) return URL.parse(trimmed)
  // `localhost:3000` is a host and a port; `file:`, `javascript:` and the like are not pages.
  if (/^[a-z][\w+.-]*:(?!\d)/i.test(trimmed)) return null
  const url = URL.parse(`https://${trimmed}`)
  if (!url) return null
  const bare = !url.hostname.includes('.') || /^[\d.]+$|^\[/.test(url.hostname)
  return bare ? URL.parse(`http://${trimmed}`) : url
}

const userConfigSchema = v.object({
  executablePath: v.optional(v.string()),
  args: v.optional(v.union([v.string(), v.array(v.string())]))
})

/**
 * The person's own agent-browser settings a thread keeps: which browser to start and how. Their
 * profile, sign-ins, extensions and connections stay out of it.
 */
function browserConfig(file: string, found: () => string | null) {
  let own: v.InferOutput<typeof userConfigSchema> = {}
  try {
    if (existsSync(file)) own = v.parse(userConfigSchema, JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    // Settings agent-browser itself would not take either: go on without them.
    process.stderr.write(`[threads] left out ${file}: ${errorMessage(error)}\n`)
  }
  const args = typeof own.args === 'string' ? [own.args] : (own.args ?? [])
  const chosen = own.executablePath && existsSync(own.executablePath) ? own.executablePath : null
  return {
    executablePath: chosen ?? found(),
    // A call between pages would otherwise go around the proxy.
    args: [...args, '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'].join(',')
  }
}

export type Browsers = ReturnType<typeof createBrowsers>

/**
 * The browsers threads look at web pages with: agent-browser, installed on this machine, one
 * isolated session per thread behind a proxy of its own (`proxy.ts`).
 */
export function createBrowsers(options: {
  /** The `agent-browser` to run. */
  executable: string
  /** Where the settings every thread's browser starts with are written. */
  dataRoot: string
  /** How many may be open at once. */
  limit?: number
  /** The person's own agent-browser settings; tests give their own. */
  userConfig?: string
  resolve?: typeof resolveHost
  /** The browser to drive, looked for each time a page opens; tests give their own. */
  find?: () => string | null
  /** Downloads one when there is none. */
  download?: () => Promise<void>
}) {
  const limit = options.limit ?? defaultLimit()
  const resolve = options.resolve ?? resolveHost
  /** When each thread's browser was last used, while it is open. */
  const used = new Map<string, number>()
  /** Local addresses the person let each thread open. */
  const granted = new Map<string, Set<string>>()
  const configFile = join(options.dataRoot, 'agent-browser.json')
  const find = options.find ?? findBrowser
  const download =
    options.download ??
    (() => downloadBrowser(options.executable, withoutBrowserSettings(process.env)))
  /** The settings as last written, to write them again only when they change. */
  let written = ''
  /** A download under way, which every thread that wants a page waits for. */
  let downloading: Promise<void> | null = null

  /** Writes the settings, and says whether there is a browser to open pages with. */
  async function prepare(): Promise<boolean> {
    const own = options.userConfig ?? join(homedir(), '.agent-browser', 'config.json')
    const { executablePath, args } = browserConfig(own, find)
    const text = `${JSON.stringify(executablePath ? { executablePath, args } : { args }, null, 2)}\n`
    if (text !== written) {
      await mkdir(options.dataRoot, { recursive: true })
      await writeFile(configFile, text)
      written = text
    }
    return executablePath !== null
  }

  /** One download at a time, whoever allowed it. */
  function startDownload(): Promise<void> {
    downloading ??= download().finally(() => {
      downloading = null
    })
    return downloading
  }

  const openElsewhere = (threadId: string) =>
    [...used].filter(([id, at]) => id !== threadId && Date.now() - at < IDLE_MS).length

  function serverFor(threadId: string, cwd: string, proxy: BrowserProxy): LocalServer {
    return {
      command: options.executable,
      args: ['mcp', '--tools', 'core,tabs,mobile'],
      env: {
        AGENT_BROWSER_CONFIG: configFile,
        AGENT_BROWSER_NAMESPACE: 'atorie',
        AGENT_BROWSER_SESSION: threadId.replaceAll(/[^\w-]/g, '_'),
        AGENT_BROWSER_PROXY: `http://127.0.0.1:${proxy.port}`,
        // Chrome goes around a proxy for this machine's own addresses unless told not to.
        AGENT_BROWSER_PROXY_BYPASS: '<-loopback>',
        AGENT_BROWSER_SCREENSHOT_DIR: join(cwd, 'screenshots'),
        AGENT_BROWSER_CONTENT_BOUNDARIES: 'true',
        AGENT_BROWSER_IDLE_TIMEOUT_MS: String(IDLE_MS),
        AGENT_BROWSER_NO_WEBMCP: 'true',
        AGENT_BROWSER_NO_VERSION_CHECK: 'true'
      }
    }
  }

  async function forThread(threadId: string, cwd: string): Promise<ThreadBrowser> {
    await prepare()
    const hosts = granted.get(threadId) ?? new Set<string>()
    granted.set(threadId, hosts)
    const proxy = await startBrowserProxy({
      root: cwd,
      allowed: (key) => hosts.has(key),
      resolve: options.resolve
    })
    const server = serverFor(threadId, cwd, proxy)

    async function decideOpen(input: Record<string, unknown>): Promise<BrowserVerdict> {
      const url = typeof input.url === 'string' ? pageURL(input.url) : null
      if (!url)
        return { behavior: 'deny', message: 'Give the http or https address of a page as `url`.' }
      // One another thread's person already said yes to; if it fails, this one is asked.
      await downloading?.catch(() => undefined)
      if (!(await prepare()))
        return { behavior: 'ask', tool: BROWSER_INSTALL, input: {}, granted: startDownload }
      const open = openElsewhere(threadId)
      if (open >= limit)
        return {
          behavior: 'deny',
          message: `Other threads have ${open} browsers open, the most this computer runs at once. Wait a minute and try again, or go on without the page.`
        }
      const wanted = { ...input, url: url.href }
      const key = hostKey(url)
      if (url.hostname !== FILES_HOST && !hosts.has(key)) {
        const found = await resolve(url.hostname).catch(() => null)
        if (!found) return { behavior: 'deny', message: `${url.hostname} has no address.` }
        if (found.local)
          return {
            behavior: 'ask',
            tool: `${BROWSER_PREFIX}open`,
            input: wanted,
            granted: () => void hosts.add(key)
          }
      }
      used.set(threadId, Date.now())
      return { behavior: 'allow', input: wanted }
    }

    return {
      server,
      async decide(tool, input) {
        if (!TOOLS.has(tool))
          return { behavior: 'deny', message: `${tool} is not available in a thread's browser.` }
        const kept = Object.fromEntries(
          Object.entries(input).filter(([name]) => !FIXED_INPUTS.has(name))
        )
        if (tool === 'open') return decideOpen(kept)
        if (tool === 'close') used.delete(threadId)
        else if (used.has(threadId)) used.set(threadId, Date.now())
        // Any other tool would start a browser of its own accord, past the limit on how many.
        else return { behavior: 'deny', message: 'Open a page first, with agent_browser_open.' }
        return { behavior: 'allow', input: kept }
      },
      async close() {
        if (used.delete(threadId)) {
          const closing = Bun.spawn([options.executable, 'close'], {
            env: { ...withoutBrowserSettings(process.env), ...server.env },
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
            windowsHide: true
          })
          await closing.exited
        }
        await proxy.close()
      }
    }
  }

  return { forThread }
}

/** An environment without the person's own agent-browser settings, which would override a thread's. */
export function withoutBrowserSettings(env: NodeJS.ProcessEnv): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const [name, value] of Object.entries(env))
    if (value !== undefined && !name.startsWith('AGENT_BROWSER_')) kept[name] = value
  return kept
}
