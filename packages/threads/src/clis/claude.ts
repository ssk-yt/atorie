import type { CLIStatus } from '#threads/protocol/hello/schema'
import * as v from 'valibot'

import { DEADLINE_MS } from '@open-pencil/std/timing'

/** What `claude auth status --json` says that we read; everything else in it stays unread. */
const authStatusSchema = v.object({
  loggedIn: v.boolean(),
  authMethod: v.optional(v.nullable(v.string())),
  subscriptionType: v.optional(v.nullable(v.string()))
})

const VERSION_PATTERN = /^(\d+\.\d+\.\d+)/

/** Runs a short command and returns its stdout, or null when it is missing, fails, or hangs. */
async function output(command: string[]): Promise<string | null> {
  try {
    const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' })
    const timer = setTimeout(() => child.kill(), DEADLINE_MS.request)
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    clearTimeout(timer)
    return code === 0 ? text : null
  } catch {
    return null
  }
}

/**
 * Whether Claude Code is installed and logged in on this machine. Reads only the login flag, how
 * it signs in, and the plan's name from its status, never the account it is logged in as (01
 * FR-H05).
 */
export async function claudeStatus(executable = 'claude'): Promise<CLIStatus> {
  const version = await output([executable, '--version'])
  if (version === null) return { found: false, loggedIn: false }
  const status = await output([executable, 'auth', 'status', '--json'])
  const parsed =
    status === null
      ? null
      : v.safeParse(v.pipe(v.string(), v.parseJson(), authStatusSchema), status)
  const auth = parsed?.success ? parsed.output : null
  const found: CLIStatus = {
    found: true,
    version: VERSION_PATTERN.exec(version.trim())?.[1],
    loggedIn: auth?.loggedIn ?? false
  }
  if (auth?.subscriptionType) found.plan = auth.subscriptionType
  if (auth?.authMethod === 'api_key') found.apiKey = true
  return found
}
