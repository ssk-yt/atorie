import type { CLIStatus } from '#threads/protocol/hello/schema'
import type { CLIName } from '#threads/protocol/schema'

import { claudeStatus } from './claude'
import { output, versionIn } from './find'
import { cliStart } from './start'
import type { WSLCLI } from './wsl'

/** The CLIs to run where they are not the ones on the PATH. */
export type CLIExecutables = Partial<Record<CLIName, string>>

/** Where a CLI is. */
type At = { executable?: string; wsl?: WSLCLI | null }

const MISSING: CLIStatus = { found: false, loggedIn: false }

/** Whether Codex is here and signed in; it says how, and never as whom (01 FR-H05). */
async function codexStatus(at: At): Promise<CLIStatus> {
  const version = await output(cliStart('codex', ['--version'], at))
  if (version === null) return MISSING
  // It says so on stderr, and fails when nobody is signed in.
  const login = await output(cliStart('codex', ['login', 'status'], at), { withErrors: true })
  const status: CLIStatus = {
    found: true,
    version: versionIn(version),
    loggedIn: login !== null && /logged in/i.test(login)
  }
  if (status.loggedIn && /api key/i.test(login ?? '')) status.apiKey = true
  return status
}

/** Whether the Antigravity CLI is here and signed in: only then does it list its models. */
async function agyStatus(at: At): Promise<CLIStatus> {
  const version = await output(cliStart('agy', ['--version'], at))
  if (version === null) return MISSING
  const models = await output(cliStart('agy', ['models'], at))
  return { found: true, version: versionIn(version), loggedIn: /\t/.test(models ?? '') }
}

/** What one of the CLIs is on this machine, or inside its WSL. */
export function cliStatus(
  cli: CLIName,
  executables: CLIExecutables = {},
  wsl?: WSLCLI | null
): Promise<CLIStatus> {
  if (cli === 'claude') return claudeStatus(executables.claude, wsl)
  const at = { executable: executables[cli], wsl }
  return cli === 'codex' ? codexStatus(at) : agyStatus(at)
}

/** The version of a CLI now, which changes as the person updates it; null when it is not here. */
export async function cliVersion(
  cli: CLIName,
  executables: CLIExecutables = {},
  wsl?: WSLCLI | null
): Promise<string | null> {
  const at = { executable: executables[cli], wsl }
  const version = await output(cliStart(cli, ['--version'], at))
  return version === null ? null : (versionIn(version) ?? version.trim())
}
