import { afterEach, describe, expect, test } from 'bun:test'

import { companionRuntime } from '@/app/threads/companion/runtime'
import { companionHint, sendBlockedReason } from '@/app/threads/live/availability'

const hello = (claude: { found: boolean; loggedIn: boolean }) => ({
  protocol: 1,
  companionVersion: '0.0.0',
  clis: { claude, codex: { found: false, loggedIn: false } },
  limits: { maxParallel: 3 }
})

afterEach(() => {
  companionRuntime.status = 'idle'
  companionRuntime.hello = null
})

describe('whether this machine can send now (03 §2.1, §2.3)', () => {
  test('it can, with the Companion up and Claude Code logged in', () => {
    companionRuntime.status = 'connected'
    companionRuntime.hello = hello({ found: true, loggedIn: true })
    expect(sendBlockedReason()).toBeNull()
    expect(companionHint()).toBeNull()
  })

  test('says why not, and what to do', () => {
    companionRuntime.status = 'connected'
    companionRuntime.hello = hello({ found: false, loggedIn: false })
    expect(sendBlockedReason()).toContain('Claude Code が見つかりません')
    companionRuntime.hello = hello({ found: true, loggedIn: false })
    expect(sendBlockedReason()).toContain('ログインしていません')
    expect(companionHint()).toContain('claude を起動してログイン')
    companionRuntime.status = 'unavailable'
    expect(sendBlockedReason()).toContain('Companion に接続できません')
    expect(companionHint()).toBe('自動でつなぎ直します')
    companionRuntime.status = 'mismatch'
    expect(sendBlockedReason()).toContain('アプリを更新してください')
  })
})
