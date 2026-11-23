import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { claudeStatus } from '#threads/clis/claude'

const folder = mkdtempSync(join(tmpdir(), 'openfigma-claude-status-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** A stand-in `claude` that prints `auth` for `auth status --json`. */
function fakeClaude(name: string, auth: Record<string, unknown>): string {
  const path = join(folder, name)
  writeFileSync(
    path,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.330 (Claude Code)"; exit 0; fi\necho '${JSON.stringify(auth)}'\n`
  )
  chmodSync(path, 0o755)
  return path
}

describe('what the Companion reports of Claude Code', () => {
  test('a plan login names the plan and never the account', async () => {
    const claude = fakeClaude('plan', {
      loggedIn: true,
      authMethod: 'claude.ai',
      subscriptionType: 'max',
      email: 'someone@example.com'
    })
    expect(await claudeStatus(claude)).toEqual({
      found: true,
      version: '2.1.330',
      loggedIn: true,
      plan: 'max'
    })
  })

  test('an API key login says so', async () => {
    const claude = fakeClaude('api-key', { loggedIn: true, authMethod: 'api_key' })
    expect(await claudeStatus(claude)).toEqual({
      found: true,
      version: '2.1.330',
      loggedIn: true,
      apiKey: true
    })
  })

  test('installed but logged out, and missing', async () => {
    const claude = fakeClaude('logged-out', { loggedIn: false, authMethod: 'none' })
    expect(await claudeStatus(claude)).toEqual({
      found: true,
      version: '2.1.330',
      loggedIn: false
    })
    expect(await claudeStatus(join(folder, 'missing'))).toEqual({ found: false, loggedIn: false })
  })
})
