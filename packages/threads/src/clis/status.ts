import type { CLIStatus } from '#threads/protocol/hello/schema'
import type { CLIName } from '#threads/protocol/schema'

import { claudeStatus } from './claude'
import { cliCommand, output, versionIn } from './find'

/** The CLIs to run where they are not the ones on the PATH. */
export type CLIExecutables = Partial<Record<CLIName, string>>

const MISSING: CLIStatus = { found: false, loggedIn: false }

/** Whether Codex is here and signed in; it says how, and never as whom (01 FR-H05). */
async function codexStatus(executable?: string): Promise<CLIStatus> {
  const command = cliCommand('codex', executable)
  const version = await output([...command, '--version'])
  if (version === null) return MISSING
  // It says so on stderr, and fails when nobody is signed in.
  const login = await output([...command, 'login', 'status'], { withErrors: true })
  const status: CLIStatus = {
    found: true,
    version: versionIn(version),
    loggedIn: login !== null && /logged in/i.test(login)
  }
  if (status.loggedIn && /api key/i.test(login ?? '')) status.apiKey = true
  return status
}

/** Whether the Antigravity CLI is here and signed in: only then does it list its models. */
async function agyStatus(executable?: string): Promise<CLIStatus> {
  const command = cliCommand('agy', executable)
  const version = await output([...command, '--version'])
  if (version === null) return MISSING
  const models = await output([...command, 'models'])
  return { found: true, version: versionIn(version), loggedIn: /\t/.test(models ?? '') }
}

/** What one of the CLIs is on this machine. */
export function cliStatus(cli: CLIName, executables: CLIExecutables = {}): Promise<CLIStatus> {
  if (cli === 'claude') return claudeStatus(executables.claude)
  return cli === 'codex' ? codexStatus(executables.codex) : agyStatus(executables.agy)
}

/** The version of a CLI now, which changes as the person updates it; null when it is not here. */
export async function cliVersion(
  cli: CLIName,
  executables: CLIExecutables = {}
): Promise<string | null> {
  const command =
    cli === 'claude' ? [executables.claude ?? 'claude'] : cliCommand(cli, executables[cli])
  const version = await output([...command, '--version'])
  return version === null ? null : (versionIn(version) ?? version.trim())
}
