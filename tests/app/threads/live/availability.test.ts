import { afterEach, describe, expect, test } from 'bun:test'

import { remoteCompanion } from '@/app/threads/companion/remote'
import { cliReady, companionRuntime } from '@/app/threads/companion/runtime'
import {
  companionHint,
  composerStandIn,
  installCommand,
  sendBlockedReason
} from '@/app/threads/live/availability'

type Status = { found: boolean; loggedIn: boolean }
const MISSING = { found: false, loggedIn: false }
const hello = (claude: Status, codex: Status = MISSING) => ({
  protocol: 1,
  companionVersion: '0.0.0',
  clis: { claude, codex },
  limits: { maxParallel: 3 }
})

afterEach(() => {
  companionRuntime.status = 'idle'
  companionRuntime.hello = null
  remoteCompanion.known = false
  remoteCompanion.reached = false
})

describe('whether this machine can send now (03 §2.1, §2.3)', () => {
  test('it can, with the Companion up and Claude Code logged in', () => {
    companionRuntime.status = 'connected'
    companionRuntime.hello = hello({ found: true, loggedIn: true })
    expect(sendBlockedReason()).toBeNull()
    expect(companionHint()).toBeNull()
    expect(cliReady('claude')).toBe(true)
  })

  test('says why not, and what to do', () => {
    companionRuntime.status = 'connected'
    companionRuntime.hello = hello({ found: false, loggedIn: false })
    expect(sendBlockedReason()).toContain('Claude Code が見つかりません')
    expect(cliReady('claude')).toBe(false)
    companionRuntime.hello = hello({ found: true, loggedIn: false })
    expect(sendBlockedReason()).toContain('ログインしていません')
    expect(cliReady('claude')).toBe(false)
    // The steps for a missing or logged-out Claude Code are the panel's, not a one-line hint.
    expect(companionHint()).toBeNull()
    companionRuntime.status = 'unavailable'
    expect(sendBlockedReason()).toContain('Companion に接続できません')
    expect(companionHint()).toBe('自動でつなぎ直します')
    companionRuntime.status = 'mismatch'
    expect(sendBlockedReason()).toContain('アプリを更新してください')
  })

  test('asks about the CLI the thread runs on, and points at the others', () => {
    companionRuntime.status = 'connected'
    companionRuntime.hello = hello(MISSING, { found: true, loggedIn: true })
    expect(sendBlockedReason(undefined, 'codex')).toBeNull()
    expect(sendBlockedReason(undefined, 'claude')).toContain('ほかのモデルを選ぶと送れます')
    expect(sendBlockedReason(undefined, 'agy')).toContain('Antigravity が見つかりません')
    companionRuntime.hello = hello(MISSING, { found: true, loggedIn: false })
    expect(sendBlockedReason(undefined, 'codex')).toContain('codex login')
  })

  test('with no Companion paired, threads stay readable and say how to connect one', () => {
    companionRuntime.status = 'none'
    expect(sendBlockedReason()).toContain('Companion とつないでいない')
    expect(companionHint()).toContain('デスクトップ版の Atorie')
  })
})

describe('where the composer would be, on a device with no Companion of its own', () => {
  test('nothing stands, when the account has none elsewhere', () => {
    companionRuntime.status = 'none'
    expect(composerStandIn()).toEqual({ note: null })
  })

  test('how to reach the account’s, until it was reached; then the composer stays', () => {
    remoteCompanion.known = true
    companionRuntime.status = 'connecting'
    expect(composerStandIn()).toEqual({ note: null })
    companionRuntime.status = 'unavailable'
    expect(composerStandIn()?.note).toContain('Tailscale')
    remoteCompanion.reached = true
    expect(composerStandIn()).toBeNull()
  })
})

describe('installing Claude Code', () => {
  test('the command is the one for the machine the Companion runs on', () => {
    expect(installCommand('claude', 'win32')).toBe('irm https://claude.ai/install.ps1 | iex')
    expect(installCommand('claude', 'darwin')).toBe(
      'curl -fsSL https://claude.ai/install.sh | bash'
    )
    expect(installCommand('claude', 'linux')).toBe('curl -fsSL https://claude.ai/install.sh | bash')
    // A Companion built before it said its platform gets the macOS and Linux command.
    expect(installCommand('claude', undefined)).toBe(
      'curl -fsSL https://claude.ai/install.sh | bash'
    )
  })
})
