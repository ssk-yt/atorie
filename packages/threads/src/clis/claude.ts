import type { CLIStatus } from '#threads/protocol/hello/schema'
import * as v from 'valibot'

import { output, versionIn } from './find'
import { cliStart } from './start'
import type { WSLCLI } from './wsl'

/** What `claude auth status --json` says that we read; everything else in it stays unread. */
const authStatusSchema = v.object({
  loggedIn: v.boolean(),
  authMethod: v.optional(v.nullable(v.string())),
  subscriptionType: v.optional(v.nullable(v.string()))
})

/**
 * Whether Claude Code is installed and logged in on this machine. Reads only the login flag, how
 * it signs in, and the plan's name from its status, never the account it is logged in as (01
 * FR-H05).
 */
export async function claudeStatus(executable?: string, wsl?: WSLCLI | null): Promise<CLIStatus> {
  const at = { executable, wsl }
  const version = await output(cliStart('claude', ['--version'], at))
  if (version === null) return { found: false, loggedIn: false }
  const status = await output(cliStart('claude', ['auth', 'status', '--json'], at))
  const parsed =
    status === null
      ? null
      : v.safeParse(v.pipe(v.string(), v.parseJson(), authStatusSchema), status)
  const auth = parsed?.success ? parsed.output : null
  const found: CLIStatus = {
    found: true,
    version: versionIn(version),
    loggedIn: auth?.loggedIn ?? false
  }
  if (auth?.subscriptionType) found.plan = auth.subscriptionType
  if (auth?.authMethod === 'api_key') found.apiKey = true
  return found
}
