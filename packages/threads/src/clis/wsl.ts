import type { LocalServer } from '#threads/browser/browsers'
import type { CLIName } from '#threads/protocol/schema'
import { decode, encode, isValid } from 'js-base64'

import { DEADLINE_MS, SECOND_MS } from '@open-pencil/std/timing'

import { output, type Start } from './find'

/*
 * The person's coding agents inside WSL, for a Companion on Windows (fork, docs/03 §3.6). They
 * start through `wsl.exe` and speak over its input and output. What they start in turn (Atorie's
 * tools, the browser) are Windows programs, which WSL runs as its own: a program in WSL often
 * cannot reach a server on Windows' 127.0.0.1.
 */

/**
 * What `wsl.exe` is asked to run: a shell that reads one line, a script, and becomes what that
 * says. Its arguments then hold no quotes or backslashes, which `wsl.exe` does not pass on as they
 * are, and what the CLI is told (its servers' tokens too) shows in no list of processes. `read`
 * takes no more than its line, so the rest of the input is the CLI's.
 */
const BOOT = 'set -f;IFS=;read -r s;eval $(echo $s|base64 -d)'
const MARK = '@@atorie@@'
const NAMES = ['claude', 'codex', 'agy'] as const satisfies readonly CLIName[]
/** Starting WSL itself, and the person's shell with all it sets up. */
const LOOK_MS = DEADLINE_MS.transfer
/** What was not found is looked for again after this, as when the person has just installed it. */
const LOOKED_MS = 3 * SECOND_MS

/** A word as a POSIX shell takes it whole. */
export const quoted = (word: string) => `'${word.replaceAll("'", "'\\''")}'`

/**
 * Finds the CLIs as the person's own shell would, and the environment it gives them. Those of
 * Windows, which WSL puts on the PATH as well, are not in it.
 */
const LOOK_SCRIPT = `
c=$(wslpath -u C:/ 2>/dev/null || echo /mnt/c/)
root=\${c%c/}
printf '%s\\n%s\\n' '${MARK}' "$root"
for name in ${NAMES.join(' ')}; do
  found=
  IFS=:
  for folder in $PATH "$HOME/.local/bin" "$HOME/.claude/local" "$HOME/.bun/bin" "$HOME/.npm-global/bin" /usr/local/bin; do
    case $folder in "$root"[a-z] | "$root"[a-z]/*) continue ;; esac
    if [ -z "$found" ] && [ -f "$folder/$name" ] && [ -x "$folder/$name" ]; then found=$folder/$name; fi
  done
  unset IFS
  printf '%s\\n' "$found"
done
env -0 | base64 | tr -d '\\n'
printf '\\n%s\\n' '${MARK}'
`

/** What each shell sets for itself, and what would tell a CLI it runs inside another. */
const OWN_NAMES =
  /^(ATORIE_LOOK|PWD|OLDPWD|SHLVL|_|WSL_INTEROP|WSLENV|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/
function environment(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  if (!isValid(text)) return env
  for (const entry of decode(text).split('\0')) {
    const [, name, value] = /^(\w+)=([\s\S]*)$/.exec(entry) ?? []
    if (name && !OWN_NAMES.test(name) && !name.startsWith('AGENT_BROWSER_')) env[name] = value
  }
  return env
}

interface Looked {
  distro: string
  /** Where WSL has Windows' drives, `/mnt/` unless the person changed it. */
  drives: string
  paths: Partial<Record<CLIName, string>>
  env: Record<string, string>
}

/** What `LOOK_SCRIPT` printed, among whatever the person's shell printed as it started. */
export function readLook(distro: string, printed: string): Looked | null {
  const body = printed.split(`${MARK}\n`).at(1)
  if (body === undefined) return null
  const [drives, ...lines] = body.split('\n')
  const paths: Looked['paths'] = {}
  for (const [index, name] of NAMES.entries()) if (lines[index]) paths[name] = lines[index]
  return { distro, drives, paths, env: environment(lines[NAMES.length] ?? '') }
}

/** The distributions the registry names, the person's default first, without Docker's own. */
export function distrosIn(text: string): string[] {
  const main = /DefaultDistribution\s+REG_SZ\s+(\{[^}]+\})/i.exec(text)?.[1]
  const found = text.split(/^HKEY_/m).flatMap((key) => {
    const name = /^\s+DistributionName\s+REG_SZ\s+(.+?)\s*$/m.exec(key)?.[1]
    if (!name || name.startsWith('docker-desktop')) return []
    return [{ name, main: main !== undefined && key.split('\n')[0].includes(main) }]
  })
  return found.toSorted((a, b) => Number(b.main) - Number(a.main)).map(({ name }) => name)
}

/** Asked of the registry: `wsl.exe` where WSL is not installed offers to install it, and waits. */
async function installedDistros(): Promise<string[]> {
  const key = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss`
  return distrosIn((await output({ command: ['reg.exe', 'query', key, '/s'] })) ?? '')
}

/** Where a Windows path is inside WSL; any other stays as it is. */
export function pathInWSL(drives: string, path: string): string {
  const [, drive, rest] = /^([a-z]):[\\/]*(.*)$/is.exec(path) ?? []
  return drive ? `${drives}${drive.toLowerCase()}/${rest.replaceAll('\\', '/')}` : path
}

/** One of the CLIs inside WSL. */
export interface WSLCLI {
  /** Its path, in WSL. */
  path: string
  /** The environment the person's shell gives it. */
  env: Readonly<Partial<Record<string, string>>>
  pathOf(windows: string): string
  /**
   * How to start it with `args` in `cwd`, a folder in WSL. `env` adds to its own, and `before` is
   * run first, as shell commands.
   */
  start(
    args: string[],
    at?: { cwd?: string; env?: Record<string, string>; before?: string[] }
  ): Start
  /** A program of Windows for it to start as an MCP server. */
  server(windows: LocalServer): LocalServer
}

export interface WSL {
  /** Whether there is one to look in, which starts nothing. */
  present(): Promise<boolean>
  cli(name: CLIName): Promise<WSLCLI | null>
}

export function createWSL(
  options: { program?: string; distros?: () => Promise<string[]> } = {}
): WSL {
  const program = options.program ?? 'wsl.exe'
  const distros = options.distros ?? installedDistros
  const looks = new Map<string, { at: number; what: Promise<Looked | null> }>()

  /** Runs `script` in a distribution, with the rest of the input left to what it becomes. */
  const starting = (distro: string, script: string): Start => ({
    command: [program, '-d', distro, '--exec', '/bin/sh', '-c', BOOT],
    first: `${encode(`unset IFS;set +f\n${script}`)}\n`
  })

  async function look(distro: string): Promise<Looked | null> {
    // Through the person's shell, whichever it is: it only has to run `sh`.
    const script = [
      `ATORIE_LOOK=${quoted(LOOK_SCRIPT)}`,
      'export ATORIE_LOOK',
      'shell=$(getent passwd "$(id -un)" | cut -d: -f7)',
      '[ -x "$shell" ] || shell=/bin/sh',
      `exec "$shell" -lic 'sh -c "$ATORIE_LOOK"' </dev/null`
    ].join('\n')
    const printed = await output(starting(distro, script), { waitMs: LOOK_MS })
    return printed === null ? null : readLook(distro, printed)
  }

  /** One look for all who ask together. What was found stays; what was not is looked for again. */
  async function lookIn(distro: string, name: CLIName): Promise<Looked | null> {
    for (;;) {
      const now = looks.get(distro) ?? startLook(distro)
      const found = await now.what
      if (found?.paths[name] || Date.now() - now.at < LOOKED_MS) return found
      if (looks.get(distro) === now) looks.delete(distro)
    }
  }
  function startLook(distro: string) {
    const now = { at: Infinity, what: look(distro) }
    looks.set(distro, now)
    void now.what.finally(() => (now.at = Date.now()))
    return now
  }

  /** The first distribution that has it: the person may work in another than their default. */
  async function lookFor(name: CLIName): Promise<Looked | null> {
    for (const distro of await distros()) {
      const found = await lookIn(distro, name)
      if (found?.paths[name]) return found
    }
    return null
  }

  return {
    present: async () => (await distros()).length > 0,
    async cli(name) {
      const found = await lookFor(name)
      const path = found?.paths[name]
      if (!found || !path) return null
      const pathOf = (windows: string) => pathInWSL(found.drives, windows)
      return {
        path,
        env: found.env,
        pathOf,
        start(args, { cwd, env, before = [] } = {}) {
          return starting(
            found.distro,
            [
              ...Object.entries({ ...found.env, ...env }).map(
                ([key, value]) => `export ${key}=${quoted(value)}`
              ),
              ...(cwd ? [`cd ${quoted(cwd)} || exit 1`] : []),
              ...before,
              `exec ${[path, ...args].map(quoted).join(' ')}`
            ].join('\n')
          )
        },
        server: ({ command, args, env }) => ({
          command: pathOf(command),
          args,
          // WSL hands a Windows program only the variables this names.
          env: { ...env, WSLENV: Object.keys(env).join(':') }
        })
      }
    }
  }
}
