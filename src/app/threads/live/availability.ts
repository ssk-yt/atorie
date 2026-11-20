import { companionRuntime } from '@/app/threads/companion/runtime'

/*
 * Whether this machine can run a thread now, and if not why, in words (03 §2.1, §2.3). Threads
 * stay readable either way: only sending waits.
 */

/** Why a message cannot be sent from this machine now, or null when it can. */
export function sendBlockedReason(): string | null {
  const { status, hello } = companionRuntime
  if (status === 'mismatch') return 'アプリと Companion の版が合いません。アプリを更新してください'
  if (status === 'connecting' || status === 'idle') return 'Companion に接続しています'
  if (status !== 'connected' || !hello) return 'Companion に接続できません。再接続を待っています'
  const claude = hello.clis.claude
  if (!claude.found) return 'Claude Code が見つかりません。入れてから使えます'
  if (!claude.loggedIn)
    return 'Claude Code にログインしていません。ターミナルで claude を起動してログインしてください'
  return null
}

/** What to do about it, for the panel's status lines: one short line, or null. */
export function companionHint(): string | null {
  const { status, hello } = companionRuntime
  if (status === 'mismatch') return 'アプリを更新すると直ります'
  if (status === 'unavailable') return '自動でつなぎ直します'
  if (!hello) return null
  if (!hello.clis.claude.found) return 'Claude Code を入れてください(https://claude.com/code)'
  if (!hello.clis.claude.loggedIn) return 'ターミナルで claude を起動してログインしてください'
  return null
}
