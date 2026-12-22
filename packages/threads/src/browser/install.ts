import { existsSync, readdirSync } from 'node:fs'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { errorMessage } from '@open-pencil/std/errors'
import { randomHex } from '@open-pencil/std/random'

import { CARRIED, type CarriedBrowser } from './carried'

/*
 * What a thread's browser needs on a person's machine: agent-browser, which the Companion carries,
 * and a browser for it to drive, which is most often there already.
 */

/**
 * The agent-browser to run: the carried one, written out beside the Companion's data, since a
 * program inside another cannot be started; else one installed on this machine; else none.
 */
export async function agentBrowserPath(
  dataRoot: string,
  carried: CarriedBrowser | null = CARRIED
): Promise<string | null> {
  const installed = process.env.ATORIE_AGENT_BROWSER_PATH || Bun.which('agent-browser')
  if (process.env.ATORIE_AGENT_BROWSER_PATH || !carried) return installed
  // A folder per version: Windows cannot replace a program that an earlier Companion left running.
  const root = join(dataRoot, 'agent-browser')
  const folder = join(root, carried.version)
  const program = join(folder, process.platform === 'win32' ? 'agent-browser.exe' : 'agent-browser')
  try {
    if (!existsSync(program)) {
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'LICENSES.txt'), carried.licenses)
      // Under another name until it is whole, so one cut short is never taken for the program.
      const partial = `${program}.${randomHex(4)}`
      await writeFile(partial, await Bun.file(carried.file).bytes())
      await chmod(partial, 0o755)
      await rename(partial, program)
    }
    for (const version of readdirSync(root))
      if (version !== carried.version)
        await rm(join(root, version), { recursive: true, force: true }).catch(() => undefined)
    return program
  } catch (error) {
    process.stderr.write(`[threads] could not write out agent-browser: ${errorMessage(error)}\n`)
    return installed
  }
}

/** Where `agent-browser install` puts Chrome for Testing, in one folder per version. */
function downloaded(home: string): string[] {
  const root = join(home, '.agent-browser', 'browsers')
  const versions = existsSync(root)
    ? readdirSync(root).filter((name) => name.startsWith('chrome-'))
    : []
  const inside = [
    'chrome.exe',
    'chrome-win64/chrome.exe',
    'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome',
    'chrome-linux64/chrome'
  ]
  return versions
    .toSorted((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .flatMap((version) => inside.map((path) => join(root, version, path)))
}

/** Where Chrome and Edge install themselves, Chrome first. */
function installed(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
    return [
      String.raw`Google\Chrome\Application\chrome.exe`,
      String.raw`Microsoft\Edge\Application\msedge.exe`
    ].flatMap((path) => roots.flatMap((root) => (root ? [`${root}\\${path}`] : [])))
  }
  if (platform === 'darwin')
    return ['Google Chrome', 'Microsoft Edge', 'Chromium'].flatMap((name) =>
      ['/Applications', join(home, 'Applications')].map(
        (root) => `${root}/${name}.app/Contents/MacOS/${name}`
      )
    )
  return ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'chromium'].flatMap(
    (name) => Bun.which(name) ?? []
  )
}

/**
 * The browser on this machine a thread's pages open in, or null when there is none. The person's
 * own Chrome or Edge comes before a downloaded one: it keeps itself up to date.
 */
export function findBrowser(
  machine: {
    platform?: NodeJS.Platform
    home?: string
    env?: NodeJS.ProcessEnv
    exists?: (path: string) => boolean
  } = {}
): string | null {
  const home = machine.home ?? homedir()
  const exists = machine.exists ?? existsSync
  const candidates = [
    ...installed(machine.platform ?? process.platform, home, machine.env ?? process.env),
    ...downloaded(home)
  ]
  return candidates.find((path) => exists(path)) ?? null
}

/** Downloads Chrome for Testing, about 200 MB, and rejects with what agent-browser said if it fails. */
export async function downloadBrowser(executable: string, env: Record<string, string>) {
  const installing = Bun.spawn([executable, 'install'], {
    env,
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
    windowsHide: true
  })
  const [said, code] = await Promise.all([
    new Response(installing.stderr).text(),
    installing.exited
  ])
  // Its progress goes to the same place, written over itself line by line.
  const last = said
    .split(/[\r\n]+/)
    .filter((line) => line.trim())
    .slice(-3)
    .join(' ')
  if (code !== 0) throw new Error(last || `agent-browser install ended with ${code}`)
}
