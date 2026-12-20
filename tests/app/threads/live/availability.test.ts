import { afterEach, describe, expect, test } from 'bun:test'

import { remoteCompanion } from '@/app/threads/companion/remote'
import { claudeReady, companionRuntime } from '@/app/threads/companion/runtime'
import {
  claudeInstallCommand,
  companionHint,
  composerStandIn,
  sendBlockedReason
} from '@/app/threads/live/availability'

const hello = (claude: { found: boolean; loggedIn: boolean }) => ({
  protocol: 1,
  companionVersion: '0.0.0',
  clis: { claude, codex: { found: false, loggedIn: false } },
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
    expect(claudeReady()).toBe(true)
  })

  test('says why not, and what to do', () => {
    companionRuntime.status = 'connected'
    companionRuntime.hello = hello({ found: false, loggedIn: false })
    expect(sendBlockedReason()).toContain('Claude Code が見つかりません')
    expect(claudeReady()).toBe(false)
    companionRuntime.hello = hello({ found: true, loggedIn: false })
    expect(sendBlockedReason()).toContain('ログインしていません')
    expect(claudeReady()).toBe(false)
    // The steps for a missing or logged-out Claude Code are the panel's, not a one-line hint.
    expect(companionHint()).toBeNull()
    companionRuntime.status = 'unavailable'
    expect(sendBlockedReason()).toContain('Companion に接続できません')
    expect(companionHint()).toBe('自動でつなぎ直します')
    companionRuntime.status = 'mismatch'
    expect(sendBlockedReason()).toContain('アプリを更新してください')
  })

  test('with no Companion paired, threads stay readable and say how to connect one', () => {
    companionRuntime.status = 'none'
    expect(sendBlockedReason()).toContain('Companion とつないでいない')
    expect(companionHint()).toContain('atorie-companion を起動すると')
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
    expect(claudeInstallCommand('win32')).toBe('irm https://claude.ai/install.ps1 | iex')
    expect(claudeInstallCommand('darwin')).toBe('curl -fsSL https://claude.ai/install.sh | bash')
    expect(claudeInstallCommand('linux')).toBe('curl -fsSL https://claude.ai/install.sh | bash')
    // A Companion built before it said its platform gets the macOS and Linux command.
    expect(claudeInstallCommand(undefined)).toBe('curl -fsSL https://claude.ai/install.sh | bash')
  })
})
