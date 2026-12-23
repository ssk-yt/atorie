import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

import { DEADLINE_MS } from '@open-pencil/std/timing'

/** How a program is started: what to run, where, and what it is given to read first. */
export interface Start {
  command: string[]
  cwd?: string
  /** Written to its input before anything else (`clis/wsl.ts`). */
  first?: string
}

/** Where the installers put the CLIs, which an app opened from a dock or a service may not search. */
function usualFolders(): string[] {
  const home = homedir()
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    const roaming = process.env.APPDATA ?? join(home, 'AppData', 'Roaming')
    return [
      join(home, '.local', 'bin'),
      join(local, 'agy', 'bin'),
      join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
      join(roaming, 'npm')
    ]
  }
  return [
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ]
}

/** How to start a CLI: `executable`, or the one installed. A name nothing has fails to start. */
export function cliCommand(name: string, executable?: string): string[] {
  const search = [process.env.PATH ?? '', ...usualFolders()].join(delimiter)
  const found = executable ?? Bun.which(name, { PATH: search }) ?? name
  // npm's own launchers on Windows are scripts, which only the shell runs.
  return /\.(cmd|bat)$/i.test(found) ? ['cmd.exe', '/d', '/c', found] : [found]
}

/** Runs a short command and returns what it printed, or null when it is missing, fails, or hangs. */
export async function output(
  { command, cwd, first }: Start,
  options: { withErrors?: boolean; waitMs?: number } = {}
): Promise<string | null> {
  try {
    const child = Bun.spawn(command, {
      cwd,
      stdout: 'pipe',
      stderr: options.withErrors ? 'pipe' : 'ignore',
      stdin: first === undefined ? 'ignore' : new Blob([first]),
      windowsHide: true
    })
    const timer = setTimeout(() => child.kill(), options.waitMs ?? DEADLINE_MS.request)
    const [text, errors, code] = await Promise.all([
      new Response(child.stdout).text(),
      options.withErrors ? new Response(child.stderr).text() : '',
      child.exited
    ])
    clearTimeout(timer)
    return code === 0 ? text + errors : null
  } catch {
    return null
  }
}

/** The version a CLI's `--version` names, wherever in the line it is. */
export function versionIn(text: string): string | undefined {
  return /\d+\.\d+\.\d+/.exec(text)?.[0]
}
