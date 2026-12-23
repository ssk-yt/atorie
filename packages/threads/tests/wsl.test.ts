import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { output } from '#threads/clis/find'
import { createPlaces } from '#threads/clis/places'
import { createWSL, distrosIn, pathInWSL, readLook } from '#threads/clis/wsl'
import { relayTo } from '#threads/relay'
import { decide } from '#threads/threads/permissions'
import { encode } from 'js-base64'

/*
 * The CLIs inside WSL, with a stand-in for `wsl.exe` that runs what it is asked to on this
 * machine. How the real one takes its arguments is checked on Windows (`fork-wsl.yml`).
 */

const folder = mkdtempSync(join(tmpdir(), 'atorie-wsl-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

function program(name: string, text: string) {
  const bin = join(folder, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`)
  chmodSync(join(bin, name), 0o755)
}

// In a home of its own, with none of the CLIs this machine has itself.
const standIn = join(folder, 'wsl.exe')
writeFileSync(
  standIn,
  `#!/bin/sh
[ "$1 $3" = "-d --exec" ] || exit 64
home='${folder}'
[ "$2" = Ubuntu ] || home=/nonexistent
shift 3
HOME=$home PATH=/usr/bin:/bin exec "$@"
`
)
chmodSync(standIn, 0o755)
const wsl = createWSL({ program: standIn, distros: async () => ['Ubuntu'] })

beforeAll(() => {
  program(
    'codex',
    [
      'case $1 in',
      '--version) echo "codex-cli 9.9.9" ;;',
      'login) echo "Logged in using ChatGPT" >&2 ;;',
      String.raw`*) printf '%s\n' "$PWD" "$ADDED" "$@"; cat ;;`,
      'esac'
    ].join('\n')
  )
})

test('starts a CLI with its arguments whole, its environment, and the input after them', async () => {
  const cli = await wsl.cli('codex')
  if (!cli) throw new Error('not found')
  const odd = ['say', `it's "quoted" $HOME \\ * %PATH%`, 'two\nlines', '日本語', '']
  const { command, first } = cli.start(odd, { cwd: folder, env: { ADDED: "a 'b' $c" } })
  // Nothing the real `wsl.exe` would read in its own way.
  expect(command.join(' ')).not.toMatch(/["\\']/)
  expect(await output({ command, first: `${first}typed\nafter` })).toBe(
    [folder, "a 'b' $c", ...odd, 'typed', 'after'].join('\n')
  )
})

test('runs a thread on the CLI here when it is ready, on the one in WSL otherwise, or as chosen', async () => {
  const kept = new Map<string, unknown>()
  const settings = {
    get: (key: string) => kept.get(key),
    set: (key: string, value: unknown) => void kept.set(key, value)
  }
  const here = join(folder, 'codex-here')
  writeFileSync(here, '#!/bin/sh\necho "codex-cli 1.0.0, Logged in"\n')
  chmodSync(here, 0o755)
  const both = createPlaces({ executables: { codex: here }, wsl, settings })
  expect(await both.status('codex')).toMatchObject({ version: '1.0.0' })
  expect(await both.at('codex')).toBeNull()
  both.choose('codex', 'wsl')
  expect(await both.status('codex')).toEqual({
    found: true,
    loggedIn: true,
    version: '9.9.9',
    place: 'wsl'
  })
  // The choice is kept for the next start.
  const next = createPlaces({ executables: { codex: here }, wsl, settings })
  expect((await next.at('codex'))?.path).toBe(join(folder, '.local', 'bin', 'codex'))

  const missing = { codex: join(folder, 'missing') }
  expect(await createPlaces({ executables: missing, wsl }).status('codex')).toMatchObject({
    version: '9.9.9',
    place: 'wsl'
  })
  // A choice of one that is no longer there leaves the other, whichever it was.
  const none = createWSL({ program: standIn, distros: async () => [] })
  const gone = createPlaces({ executables: { codex: here }, wsl: none, settings })
  expect(await gone.status('codex')).toMatchObject({ version: '1.0.0' })
  expect(await gone.at('codex')).toBeNull()
  const left = createPlaces({ executables: missing, wsl })
  left.choose('codex', 'here')
  expect(await left.status('codex')).toMatchObject({ version: '9.9.9', place: 'wsl' })
  expect(await createPlaces({ executables: missing }).status('codex')).toEqual({
    found: false,
    loggedIn: false
  })
})

test('finds a CLI in a distribution other than the default', async () => {
  const several = createWSL({ program: standIn, distros: async () => ['Ubuntu-22.04', 'Ubuntu'] })
  expect((await several.cli('codex'))?.start([]).command).toContain('Ubuntu')
  expect(await several.cli('agy')).toBeNull()
})

describe('what WSL and Windows say', () => {
  test('paths of Windows as WSL has them', () => {
    expect(pathInWSL('/mnt/', String.raw`C:\Users\a b\x.exe`)).toBe('/mnt/c/Users/a b/x.exe')
    expect(pathInWSL('/', 'D:/x')).toBe('/d/x')
    expect(pathInWSL('/mnt/', '/home/a')).toBe('/home/a')
  })

  test('the default distribution first, and never the one of Docker', () => {
    const key = String.raw`HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Lxss`
    const distro = (id: string, name: string) =>
      `${key}\\{${id}}\r\n    State    REG_DWORD    0x1\r\n    DistributionName    REG_SZ    ${name}\r\n`
    const text = `\r\n${key}\r\n    DefaultDistribution    REG_SZ    {b}\r\n\r\n${[
      distro('a', 'Debian'),
      distro('b', 'Ubuntu-24.04'),
      distro('c', 'docker-desktop')
    ].join('\r\n')}`
    expect(distrosIn(text)).toEqual(['Ubuntu-24.04', 'Debian'])
    expect(distrosIn('')).toEqual([])
  })

  test("what the person's shell prints as it starts is no part of the answer", () => {
    const env = encode('PATH=/bin\0WSL_INTEROP=/run/1\0TWO=a\nb\0')
    const printed = `Welcome!\n@@atorie@@\n/mnt/\n/usr/bin/claude\n\n\n${env}\n@@atorie@@\nbye`
    expect(readLook('Ubuntu', printed)).toEqual({
      distro: 'Ubuntu',
      drives: '/mnt/',
      paths: { claude: '/usr/bin/claude' },
      env: { PATH: '/bin', TWO: 'a\nb' }
    })
    expect(readLook('Ubuntu', 'no shell')).toBeNull()
  })
})

test('keeps an agent inside WSL to its working folder', () => {
  const context = {
    mode: 'auto' as const,
    cwd: '/mnt/c/Users/a/threads/t',
    readOnly: null,
    remembered: new Set<string>()
  }
  const read = (path: string) => decide('Read', { file_path: path }, context).behavior
  expect(read('/mnt/c/Users/a/threads/t/x.png')).toBe('allow')
  expect(read('screenshots/x.png')).toBe('allow')
  expect(read('/mnt/c/Users/a/threads/other/x.png')).toBe('deny')
  expect(read('/mnt/c/Users/a/threads/t/../../secret')).toBe('deny')
  expect(read(String.raw`C:\Users\a\secret`)).toBe('deny')
  expect(read('/home/a/.ssh/id')).toBe('deny')
})

test("passes an agent's calls on to the server, and answers one it cannot pass", async () => {
  const editor = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'fakes', 'editor-mcp.ts'), join(folder, 'data')],
    { stdin: 'pipe', stdout: 'pipe' }
  )
  const ready = await editor.stdout.getReader().read()
  const served: { url: string; token: string } = JSON.parse(new TextDecoder().decode(ready.value))
  const entry = join(import.meta.dir, 'fakes', 'relay.ts')
  const headers = { authorization: `Bearer ${served.token}` }
  const hello = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' }
    }
  }
  const messages = [
    hello,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 'tools', method: 'tools/list' }
  ]
  async function ask(url: string, sent: object[], answers: number) {
    const { command, env } = relayTo({ url, headers }, entry)
    const child = Bun.spawn([process.execPath, command], {
      env: { ...process.env, ...env },
      stdin: 'pipe',
      stdout: 'pipe'
    })
    for (const message of sent) void child.stdin.write(`${JSON.stringify(message)}\n`)
    void child.stdin.flush()
    const got: { id: unknown; result?: { tools?: unknown[] }; error?: unknown }[] = []
    let text = ''
    for await (const chunk of child.stdout) {
      text += new TextDecoder().decode(chunk)
      const lines = text.split('\n')
      text = lines.pop() ?? ''
      for (const line of lines) got.push(JSON.parse(line))
      if (got.length === answers) void child.stdin.end()
    }
    expect(await child.exited).toBe(0)
    return got
  }
  try {
    const got = await ask(served.url, messages, 2)
    expect(got.map(({ id }) => id)).toEqual([1, 'tools'])
    expect(got[1].result?.tools?.length).toBeGreaterThan(10)
  } finally {
    void editor.stdin.end()
    await editor.exited
  }
  const [refused] = await ask(served.url, [hello], 1)
  expect(refused).toMatchObject({ id: 1, error: { code: -32603 } })
})
