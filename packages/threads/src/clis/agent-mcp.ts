import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { CLI_LABELS, type CLIName } from '#threads/protocol/schema'
import * as v from 'valibot'

import { DEADLINE_MS } from '@open-pencil/std/timing'

import type { Start } from './find'
import { cliStart } from './start'
import type { WSLCLI } from './wsl'

/*
 * Headless Atorie in the person's own coding agents (fork, docs/03 §2.4 `agentAccess.*`): a switch
 * in the app's MCP settings registers the program the Companion keeps in place
 * (`server/agent-command.ts`), for every project, by the CLI's own command, which alone knows
 * where and how it keeps its servers.
 */

/** The name it goes by among the person's MCP servers. */
const SERVER_NAME = 'atorie'

export type AgentAccessState = 'added' | 'not-added' | 'other'

type Ran = { code: number; output: string }

export type AgentMCPOptions = {
  /** The person's coding agent. */
  cli: CLIName
  /** Where it is, when it is not the one on the PATH. */
  executable?: string
  /** The program to register, of Windows for one inside WSL too. */
  program: string
  /** The coding agent inside WSL, in place of the one here. */
  wsl?: WSLCLI | null
  run?: (command: string[]) => Promise<Ran>
}

/** How a CLI is asked about its servers, and told of one for every project. */
interface Commands {
  look: string[]
  /** The command it has under the name, or null when it has none. */
  registered(ran: Ran): string | null
  add(program: string): string[]
  remove: string[]
}

const codexServerSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({ transport: v.object({ command: v.optional(v.string(), '') }) })
)

const COMMANDS: Record<CLIName, Commands> = {
  claude: {
    look: ['get', SERVER_NAME],
    registered: ({ code, output }) => (code === 0 && /Scope:\s*User/i.test(output) ? output : null),
    add: (program) => ['add', '--scope', 'user', SERVER_NAME, program, 'mcp'],
    remove: ['remove', '--scope', 'user', SERVER_NAME]
  },
  codex: {
    look: ['get', SERVER_NAME, '--json'],
    registered({ code, output }) {
      if (code !== 0) return null
      // It may warn about other things before the answer.
      const answer = v.safeParse(
        codexServerSchema,
        output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1)
      )
      return answer.success ? answer.output.transport.command : ''
    },
    add: (program) => ['add', SERVER_NAME, '--', program, 'mcp'],
    remove: ['remove', SERVER_NAME]
  },
  agy: {
    look: ['list'],
    registered: ({ output }) =>
      output.split('\n').find((line) => line.split(/\s/)[0] === SERVER_NAME) ?? null,
    add: (program) => ['add', SERVER_NAME, program, 'mcp'],
    remove: ['remove', SERVER_NAME]
  }
}

async function runCommand({ command, cwd, first }: Start): Promise<Ran> {
  const child = Bun.spawn(command, {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: first === undefined ? 'ignore' : new Blob([first]),
    windowsHide: true
  })
  const timer = setTimeout(() => child.kill(), DEADLINE_MS.slowRequest)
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

export function createAgentMCP(options: AgentMCPOptions) {
  const { cli, executable, wsl } = options
  const pathOf = (path: string) => wsl?.pathOf(path) ?? path
  const program = pathOf(options.program)
  // Outside any project, where only what is registered for every project shows.
  const cwd = pathOf(dirname(options.program))
  const commands = COMMANDS[cli]
  const mcp = (args: string[]) => {
    const start = cliStart(cli, ['mcp', ...args], { executable, wsl, cwd })
    return options.run ? options.run(start.command) : runCommand(start)
  }

  /** Whether it is registered for every project; `other` names another program of the same name. */
  async function state(): Promise<AgentAccessState> {
    const registered = commands.registered(await mcp(commands.look))
    if (registered === null) return 'not-added'
    return registered.includes(program) ? 'added' : 'other'
  }

  async function change(args: string[]) {
    const { code, output } = await mcp(args)
    if (code !== 0) throw new Error(output.trim() || `${CLI_LABELS[cli]}: mcp ${args[0]} failed`)
  }

  return {
    state,
    /** Registers it, unless something else goes by its name, which stays as it is. */
    async add(): Promise<AgentAccessState> {
      const now = await state()
      if (now !== 'not-added') return now
      await change(commands.add(program))
      return state()
    },
    async remove(): Promise<AgentAccessState> {
      if ((await state()) !== 'added') return state()
      await change(commands.remove)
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
