import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { installAgentCommand } from '#threads/server/agent-command'

let folder = ''
const lines: string[] = []
const log = (line: string) => void lines.push(line)

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'atorie-agent-command-'))
  lines.length = 0
})
afterEach(() => rm(folder, { recursive: true, force: true }))

async function program(text: string) {
  const path = join(folder, 'companion')
  await writeFile(path, text)
  return path
}

test('puts an executable copy at a place that stays, and replaces it with another build', async () => {
  const dataRoot = join(folder, 'data')
  const first = await installAgentCommand({
    dataRoot,
    program: await program('first'),
    platform: 'linux',
    log
  })
  expect(first).toBe(join(dataRoot, 'bin', 'atorie'))
  expect(((await stat(first ?? '')).mode & 0o111) !== 0).toBe(true)

  const second = await installAgentCommand({
    dataRoot,
    program: await program('second build'),
    platform: 'linux',
    log
  })
  expect(second).toBe(first)
  expect(await readFile(second ?? '', 'utf8')).toBe('second build')
  expect((await readdir(join(dataRoot, 'bin'))).toSorted()).toEqual(['atorie', 'atorie.build'])
  expect(lines).toEqual([])
})

test('leaves the copy alone while the build is the same', async () => {
  const options = {
    dataRoot: folder,
    program: await program('one'),
    platform: 'linux',
    log
  } as const
  const place = (await installAgentCommand(options)) ?? ''
  await writeFile(place, 'not touched')
  await installAgentCommand(options)
  expect(await readFile(place, 'utf8')).toBe('not touched')
})

test('on Windows sets a running copy aside, and clears it the next time', async () => {
  const at = { dataRoot: folder, platform: 'win32', log } as const
  await installAgentCommand({ ...at, program: await program('one') })
  const place = await installAgentCommand({ ...at, program: await program('another') })
  expect(await readFile(place ?? '', 'utf8')).toBe('another')
  const aside = async () => (await readdir(join(folder, 'bin'))).filter((f) => f.includes('.old-'))
  expect(await aside()).toHaveLength(1)
  await installAgentCommand({ ...at, program: join(folder, 'companion') })
  expect(await aside()).toHaveLength(0)
})

test('names no command from the repository, and keeps an older copy when copying fails', async () => {
  expect(await installAgentCommand({ dataRoot: folder, program: null, log })).toBeNull()
  await mkdir(join(folder, 'bin'))
  await writeFile(join(folder, 'bin', 'atorie'), 'older')
  const options = {
    dataRoot: folder,
    program: join(folder, 'gone'),
    platform: 'linux',
    log
  } as const
  expect(await installAgentCommand(options)).toBe(join(folder, 'bin', 'atorie'))
  expect(lines).toHaveLength(1)
})
