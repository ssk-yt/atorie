import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { DEADLINE_MS } from '@open-pencil/std/timing'

/*
 * Headless Atorie in the person's own Claude Code (fork, docs/03 §2.4 `agentAccess.*`): the button
 * in the app's MCP settings registers the program the Companion keeps in place
 * (`server/agent-command.ts`), for every project, by Claude Code's own command, which alone knows
 * where and how it keeps its servers.
 */

/** The name it goes by among the person's MCP servers. */
const SERVER_NAME = 'atorie'

export type AgentAccessState = 'added' | 'not-added' | 'other'

type Ran = { code: number; output: string }

export type ClaudeMCPOptions = {
  /** The person's Claude Code. */
  executable?: string
  /** The program to register. */
  program: string
  run?: (command: string[]) => Promise<Ran>
}

async function runCommand(command: string[], cwd: string): Promise<Ran> {
  // Outside any project, where only what is registered for every project shows.
  const child = Bun.spawn(command, { cwd, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
  const timer = setTimeout(() => child.kill(), DEADLINE_MS.request)
  try {
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited
    ])
    return { code, output: `${out}\n${err}` }
  } finally {
    clearTimeout(timer)
  }
}

export function createClaudeMCP(options: ClaudeMCPOptions) {
  const { program, executable = 'claude' } = options
  const run = options.run ?? ((command) => runCommand(command, dirname(program)))
  const claude = (...args: string[]) => run([executable, 'mcp', ...args])

  /** Whether it is registered for every project; `other` names another program of the same name. */
  async function state(): Promise<AgentAccessState> {
    const { code, output } = await claude('get', SERVER_NAME)
    if (code !== 0 || !/Scope:\s*User/i.test(output)) return 'not-added'
    return output.includes(program) ? 'added' : 'other'
  }

  async function change(...args: string[]) {
    const { code, output } = await claude(...args)
    if (code !== 0) throw new Error(output.trim() || `claude mcp ${args[0]} failed`)
  }

  return {
    state,
    /** Registers it, unless something else goes by its name, which stays as it is. */
    async add(): Promise<AgentAccessState> {
      const now = await state()
      if (now !== 'not-added') return now
      await change('add', '--scope', 'user', SERVER_NAME, program, 'mcp')
      return state()
    },
    async remove(): Promise<AgentAccessState> {
      if ((await state()) !== 'added') return state()
      await change('remove', '--scope', 'user', SERVER_NAME)
      return state()
    }
  }
}

/** Keeps which tools the person turned off beside the program, which reads them as it starts. */
export async function keepDisabledTools(program: string, disabledTools: readonly string[]) {
  const file = join(dirname(program), 'atorie-mcp.json')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ disabledTools }))
}
