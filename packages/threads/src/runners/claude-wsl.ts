import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Transform } from 'node:stream'

import { quoted, type WSLCLI } from '#threads/clis/wsl'
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk'

/*
 * Claude Code inside WSL under an Agent SDK on Windows (fork, docs/03 §3.6). The SDK takes both to
 * share one disk: it writes a resumed session where the CLI is told to find its settings, and
 * keeps only the session lines said to be written there. Here the CLI keeps to its own settings
 * and login in WSL, so the session is copied to it, and what it says of its files is put in the
 * SDK's terms.
 */

/** The longest folder name Claude Code gives a project before it shortens it with a hash. */
const PROJECT_NAME_MAX = 200
const MIRROR = Buffer.from('{"type":"transcript_mirror"')
const NEWLINE = 10

/** The folder Claude Code keeps the sessions of a working folder in. */
function projectFolder(cwd: string): string {
  const name = cwd.replaceAll(/[^a-zA-Z0-9]/g, '-')
  if (name.length > PROJECT_NAME_MAX)
    throw new Error(`The thread's working folder has too long a path for WSL: ${cwd}`)
  return name
}

/** The session files the SDK wrote for the CLI to resume from, under the settings folder it made. */
function sessionsIn(settings: string): string[] {
  const projects = join(settings, 'projects')
  if (!existsSync(projects)) return []
  return readdirSync(projects, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.jsonl'))
    .map((file) => join(projects, file))
}

/** What the SDK set for the CLI, which its own environment in WSL goes without. */
function addedEnv(env: SpawnOptions['env']): Record<string, string> {
  const added: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    // Where Windows' Claude Code keeps its settings and login.
    if (name === 'CLAUDE_CONFIG_DIR' || name === 'CLAUDE_SECURESTORAGE_CONFIG_DIR') continue
    if (value === undefined || !/^\w+$/.test(name)) continue
    if (value !== process.env[name] || name === 'CLAUDE_AGENT_SDK_VERSION') added[name] = value
  }
  return added
}

/** A line saying which session file grew, with the file where the SDK looks for it. */
function mirrored(line: Buffer, projects: string): Buffer {
  if (!line.subarray(0, MIRROR.length).equals(MIRROR)) return line
  const frame: { filePath?: unknown } = JSON.parse(line.toString('utf8'))
  if (typeof frame.filePath !== 'string') return line
  const inside = frame.filePath.split('/projects/').at(-1) ?? ''
  return Buffer.from(
    `${JSON.stringify({ ...frame, filePath: join(projects, ...inside.split('/')) })}\n`
  )
}

/** The CLI's output, a line at a time, with `mirrored` over each. */
function translated(projects: string): Transform {
  let rest: Buffer[] = []
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      let from = 0
      for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, from)) {
        rest.push(chunk.subarray(from, end + 1))
        this.push(mirrored(Buffer.concat(rest), projects))
        rest = []
        from = end + 1
      }
      if (from < chunk.length) rest.push(chunk.subarray(from))
      done()
    },
    flush(done) {
      if (rest.length > 0) this.push(Buffer.concat(rest))
      done()
    }
  })
}

/** Starts Claude Code in WSL as the SDK would have here (`spawnClaudeCodeProcess`). */
export function claudeInWSL(wsl: WSLCLI) {
  return ({ args, cwd = '/tmp', env, signal }: SpawnOptions): SpawnedProcess => {
    const settings = env.CLAUDE_CONFIG_DIR
    const before: string[] = []
    // A folder of the SDK's own making holds the session to resume.
    if (settings && settings !== process.env.CLAUDE_CONFIG_DIR) {
      const own = wsl.env.CLAUDE_CONFIG_DIR ?? `${wsl.env.HOME}/.claude`
      const folder = quoted(`${own}/projects/${projectFolder(cwd)}`)
      before.push(`mkdir -p ${folder} || exit 1`)
      for (const file of sessionsIn(settings))
        before.push(`cp ${quoted(wsl.pathOf(file))} ${folder}/ || exit 1`)
    }
    const { command, first } = wsl.start(args, { cwd, env: addedEnv(env), before })
    const child = spawn(command[0], command.slice(1), {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      signal
    })
    child.stdin.write(first)
    const stdout = child.stdout.pipe(
      translated(join(settings ?? join(homedir(), '.claude'), 'projects'))
    )
    return {
      stdin: child.stdin,
      stdout,
      get killed() {
        return child.killed
      },
      get exitCode() {
        return child.exitCode
      },
      get signalCode() {
        return child.signalCode
      },
      kill: child.kill.bind(child),
      on: child.on.bind(child),
      once: child.once.bind(child),
      off: child.off.bind(child)
    }
  }
}
