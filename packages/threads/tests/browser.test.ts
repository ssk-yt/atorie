import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isLocalAddress, resolveHost } from '#threads/browser/addresses'
import {
  BROWSER_INSTALL,
  createBrowsers,
  pageURL,
  withoutBrowserSettings
} from '#threads/browser/browsers'
import { agentBrowserPath, downloadBrowser, findBrowser } from '#threads/browser/install'
import { FILES_HOST, startBrowserProxy, type BrowserProxy } from '#threads/browser/proxy'

let root = ''
let site: ReturnType<typeof Bun.serve>
let proxy: BrowserProxy
const allowed = new Set<string>()

/** Sends raw bytes to the proxy, as a browser would, and reads until it hangs up. */
function send(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let got = ''
    const socket = connect({ host: '127.0.0.1', port: proxy.port }, () => socket.write(text))
    socket.on('data', (chunk) => (got += chunk.toString()))
    socket.on('close', () => resolve(got))
    socket.on('error', reject)
  })
}
const get = (url: string) => send(`GET ${url} HTTP/1.1\r\nHost: x\r\nProxy-Connection: a\r\n\r\n`)

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'atorie-browser-'))
  await mkdir(join(root, 'work', 'artifacts'), { recursive: true })
  await writeFile(join(root, 'work', 'artifacts', 'index.html'), '<h1>Saved</h1>')
  await writeFile(join(root, 'secret.txt'), 'secret')
  await symlink(join(root, 'secret.txt'), join(root, 'work', 'link.txt'))
  site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) =>
      new Response(
        `${request.method} ${new URL(request.url).pathname} ${request.headers.get('proxy-connection')} ${await request.text()}`
      )
  })
  proxy = await startBrowserProxy({
    root: join(root, 'work'),
    allowed: (key) => allowed.has(key),
    // Stands for a public name, and for one that points back at this machine.
    resolve: async (host) =>
      host === 'public.test' ? { addresses: ['127.0.0.1'], local: false } : resolveHost(host)
  })
})
afterAll(async () => {
  await proxy.close()
  await site.stop(true)
  await rm(root, { recursive: true, force: true })
})

describe('local addresses', () => {
  test('this machine, its networks and special ranges are local', () => {
    const local =
      '127.0.0.1 10.1.2.3 172.20.0.1 192.168.1.1 100.100.1.1 169.254.169.254 0.0.0.0 ' +
      '::1 :: fd7a:115c::1 fe80::1 ::ffff:127.0.0.1 2002:7f00:1::'
    for (const address of local.split(' '))
      expect([address, isLocalAddress(address)]).toEqual([address, true])
    for (const address of ['93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700::1111'])
      expect([address, isLocalAddress(address)]).toEqual([address, false])
  })
})

describe("the browser's proxy", () => {
  test('passes a public page on, without the headers meant for the proxy', async () => {
    const reply = await send(
      `POST http://public.test:${site.port}/a?b HTTP/1.1\r\nHost: public.test\r\nProxy-Connection: x\r\nContent-Length: 2\r\n\r\nhi`
    )
    expect(reply).toStartWith('HTTP/1.1 200')
    expect(reply).toEndWith('POST /a null hi')
  })

  test('refuses this machine until the person allowed that port', async () => {
    const url = `http://localhost:${site.port}/`
    expect(await get(url)).toStartWith('HTTP/1.1 403')
    expect(await get(`http://[::ffff:127.0.0.1]:${site.port}/`)).toStartWith('HTTP/1.1 403')
    expect(await send(`CONNECT 127.0.0.1:${site.port} HTTP/1.1\r\n\r\n`)).toStartWith(
      'HTTP/1.1 403'
    )
    allowed.add(`localhost:${site.port}`)
    expect(await get(url)).toContain('GET / null')
  })

  test('tunnels', async () => {
    const reply = await send(
      `CONNECT public.test:${site.port} HTTP/1.1\r\n\r\nGET /in HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n`
    )
    expect(reply).toStartWith('HTTP/1.1 200 Connection Established')
    expect(reply).toContain('GET /in')
  })

  test("serves the working folder's files and nothing outside it", async () => {
    const saved = await get(`http://${FILES_HOST}/artifacts/index.html`)
    expect(saved).toContain('text/html')
    expect(saved).toEndWith('<h1>Saved</h1>')
    for (const path of ['link.txt', '%2e%2e%2fsecret.txt', '..%2fsecret.txt', 'artifacts', 'none'])
      expect(await get(`http://${FILES_HOST}/${path}`)).toStartWith('HTTP/1.1 404')
  })

  test('answers nothing but a proxy request', async () => {
    expect(await get('/artifacts/index.html')).toStartWith('HTTP/1.1 400')
  })
})

describe("a thread's browser", () => {
  const browsers = (limit = 2, extra: Partial<Parameters<typeof createBrowsers>[0]> = {}) =>
    createBrowsers({
      find: () => '/usr/bin/browser',
      executable: 'true',
      dataRoot: join(root, 'data'),
      userConfig: join(root, 'config.json'),
      limit,
      resolve: async (host) => ({ addresses: ['192.0.2.1'], local: host === 'localhost' }),
      ...extra
    })

  test('an address without a scheme is https, or http on this machine; others are no page', () => {
    expect(pageURL('example.com/a')?.href).toBe('https://example.com/a')
    expect(pageURL('localhost:3000')?.href).toBe('http://localhost:3000/')
    expect(pageURL('127.0.0.1:80/x')?.href).toBe('http://127.0.0.1/x')
    for (const text of ['file:///etc/passwd', 'about:blank', 'view-source:https://a.b', ''])
      expect(pageURL(text)).toBeNull()
  })

  test('opens public pages, asks once for each local one, and keeps to its own session', async () => {
    const browser = await browsers().forThread('t_1', join(root, 'work'))
    expect((await browser.decide('screenshot', {})).behavior).toBe('deny')
    expect(
      await browser.decide('open', { url: 'example.com', session: 'x', extraArgs: [] })
    ).toEqual({ behavior: 'allow', input: { url: 'https://example.com/' } })
    expect((await browser.decide('screenshot', { fullPage: true })).behavior).toBe('allow')
    expect((await browser.decide('read', { url: 'https://example.com' })).behavior).toBe('deny')
    expect((await browser.decide('open', { url: 'file:///etc/passwd' })).behavior).toBe('deny')
    const local = await browser.decide('open', { url: 'localhost:3000' })
    if (local.behavior !== 'ask') throw new Error(local.behavior)
    await local.granted()
    expect((await browser.decide('open', { url: 'localhost:3000/b' })).behavior).toBe('allow')
    expect((await browser.decide('open', { url: 'localhost:3001' })).behavior).toBe('ask')
    await browser.close()
  })

  test('with no browser here, asks once to download one, and threads share the download', async () => {
    let here: string | null = null
    let downloads = 0
    const all = browsers(2, {
      userConfig: join(root, 'none.json'),
      find: () => here,
      download: async () => {
        downloads++
        await Bun.sleep(5)
        here = '/downloaded'
      }
    })
    const first = await all.forThread('t_1', root)
    const second = await all.forThread('t_2', root)
    const open = { url: 'https://example.com' }
    const asked = await first.decide('open', open)
    if (asked.behavior !== 'ask') throw new Error(asked.behavior)
    expect(asked.tool).toBe(BROWSER_INSTALL)
    const done = asked.granted()
    expect((await second.decide('open', open)).behavior).toBe('allow')
    await done
    expect((await first.decide('open', open)).behavior).toBe('allow')
    expect(downloads).toBe(1)
    await Promise.all([first.close(), second.close()])
  })

  test('only so many are open at once', async () => {
    const all = browsers(1)
    const first = await all.forThread('t_1', root)
    const second = await all.forThread('t_2', root)
    const open = { url: 'https://example.com' }
    expect((await first.decide('open', open)).behavior).toBe('allow')
    expect((await second.decide('open', open)).behavior).toBe('deny')
    await first.close()
    expect((await second.decide('open', open)).behavior).toBe('allow')
    await second.close()
  })

  test("takes which browser to start from the person's settings, and nothing else", async () => {
    await writeFile(
      join(root, 'config.json'),
      JSON.stringify({ executablePath: process.execPath, args: '--no-sandbox', profile: 'Default' })
    )
    const browser = await browsers().forThread('t_1', root)
    const config: unknown = JSON.parse(
      await readFile(join(root, 'data/agent-browser.json'), 'utf8')
    )
    expect(config).toEqual({
      executablePath: process.execPath,
      args: '--no-sandbox,--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
    })
    await browser.close()
    expect(withoutBrowserSettings({ AGENT_BROWSER_PROFILE: 'Default', PATH: '/bin' })).toEqual({
      PATH: '/bin'
    })
  })
})

describe('the browser on this machine', () => {
  const windows = (paths: string[]) =>
    findBrowser({
      platform: 'win32',
      home: '/none',
      env: { PROGRAMFILES: 'C:/P', 'PROGRAMFILES(X86)': 'C:/P86' },
      exists: (path) => paths.includes(path.replaceAll('\\', '/'))
    })?.replaceAll('\\', '/')

  test('Chrome first, then Edge, then none', () => {
    const edge = 'C:/P86/Microsoft/Edge/Application/msedge.exe'
    const chrome = 'C:/P/Google/Chrome/Application/chrome.exe'
    expect(windows([edge, chrome])).toBe(chrome)
    expect(windows([edge])).toBe(edge)
    expect(windows([])).toBeUndefined()
  })

  test('a downloaded one is found, the newest first', async () => {
    const home = join(root, 'home')
    const at = (version: string) => join(home, '.agent-browser/browsers', version, 'chrome')
    for (const version of ['chrome-99.0', 'chrome-159.0']) {
      await mkdir(join(at(version), '..'), { recursive: true })
      await writeFile(at(version), '')
    }
    expect(findBrowser({ platform: 'win32', home, env: {} })).toBe(at('chrome-159.0'))
  })

  test('the carried agent-browser is written out whole, and older ones go', async () => {
    const data = join(root, 'carried')
    await mkdir(join(data, 'agent-browser', '0.1.0'), { recursive: true })
    const file = join(root, 'program')
    await writeFile(file, '#!/bin/sh\necho "no network" >&2\nexit 1\n')
    const carried = { version: '0.2.0', file, licenses: 'Apache-2.0' }
    const path = await agentBrowserPath(data, carried)
    expect(path).toStartWith(join(data, 'agent-browser', '0.2.0'))
    expect(await readdir(join(data, 'agent-browser'))).toEqual(['0.2.0'])
    expect(await agentBrowserPath(data, carried)).toBe(path)
    // What it says when a download fails reaches the agent.
    await expect(downloadBrowser(path ?? '', {})).rejects.toThrow('no network')
  })
})
