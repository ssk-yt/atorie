#!/usr/bin/env bun
// Run on Windows with a WSL (`fork-wsl.yml`): a made-up `codex` inside it, found and started as
// the Companion does, and Atorie's tools reached from there through the compiled relay.
import { deepStrictEqual, ok } from 'node:assert'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { output } from '#threads/clis/find'
import { createPlaces } from '#threads/clis/places'
import { createWSL } from '#threads/clis/wsl'
import { relayTo } from '#threads/relay'
import { startChildRPC } from '#threads/runners/child-rpc'

const say = (...what: unknown[]) =>
  process.stdout.write(
    `${what.map((it) => (typeof it === 'string' ? it : JSON.stringify(it))).join(' ')}\n`
  )
const relay = process.argv[2]
const CODEX = `#!/bin/sh
case $1 in
  --version) echo "codex-cli 9.9.9" ;;
  login) echo "Logged in using ChatGPT" >&2 ;;
  echo) shift; printf '%s\\n' "$PWD" "$ADDED" "$@"; cat ;;
  serve) shift; exec "$@" ;;
esac
`
const install = Bun.spawnSync(
  [
    'wsl.exe',
    '--exec',
    '/bin/sh',
    '-c',
    'mkdir -p ~/.local/bin;cat>~/.local/bin/codex;chmod +x ~/.local/bin/codex'
  ],
  { stdin: Buffer.from(CODEX) }
)
say('install', install.exitCode, install.stderr.toString())

const wsl = createWSL()
ok(await wsl.present())
const places = createPlaces({ wsl })
say('status', await places.status('codex'))
const cli = await places.at('codex')
ok(cli, 'codex is found in WSL')

const folder = mkdtempSync(join(tmpdir(), 'atorie wsl '))
const cwd = cli.pathOf(folder)
const odd = [
  'a b',
  `it's "quoted" $HOME \\ * %PATH%`,
  'two\nlines',
  '日本語',
  '',
  'x'.repeat(40_000)
]
const { command, first } = cli.start(['echo', ...odd], { cwd, env: { ADDED: "a 'b' $c" } })
deepStrictEqual(
  await output({ command, first: `${first}typed\nafter` }),
  [cwd, "a 'b' $c", ...odd, 'typed', 'after'].join('\n')
)
say('arguments and input pass whole')

const editor = Bun.spawn(
  [process.execPath, join(import.meta.dir, 'fakes', 'editor-mcp.ts'), join(folder, 'data')],
  { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }
)
const ready = await editor.stdout.getReader().read()
const served: { url: string; token: string } = JSON.parse(new TextDecoder().decode(ready.value))
const server = cli.server(
  relayTo({ url: served.url, headers: { authorization: `Bearer ${served.token}` } }, relay)
)
const rpc = startChildRPC(
  cli.start(['serve', server.command, ...server.args], { cwd, env: server.env }),
  { notified: () => undefined, asked: () => Promise.reject(new Error('Not available')) }
)
void rpc.ended.then((why) => say('relay ended', why))
await rpc.request('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'test', version: '0' }
})
rpc.notify('notifications/initialized')
const listed = await rpc.request('tools/list')
const tools: unknown = typeof listed === 'object' && listed ? Reflect.get(listed, 'tools') : null
ok(Array.isArray(tools) && tools.length > 10)
say(`${tools.length} tools through the relay`)
await rpc.close()
editor.kill()
process.exit(0)
