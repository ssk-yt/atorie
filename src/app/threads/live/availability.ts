import type { EditorStore } from '@/app/editor/active-store'
import { companionMissing, companionRuntime } from '@/app/threads/companion/runtime'

/*
 * Whether this machine can run a thread now, and if not why, in words (03 §2.1, §2.3). Threads
 * stay readable either way: only sending waits.
 */

/**
 * Why a message cannot be sent from this machine now, or null when it can. `store` is the
 * document's tab: only someone who may edit the document directs its agents (03 §2.8).
 */
export function sendBlockedReason(store?: Pick<EditorStore, 'state'>): string | null {
  if (store?.state.hostRestrictions.readOnly) return 'この文書を編集できる人だけが指示できます'
  if (companionMissing()) return 'この PC の Companion とつないでいないので、指示を送れません'
  const { status, hello } = companionRuntime
  if (status === 'mismatch') return 'アプリと Companion の版が合いません。アプリを更新してください'
  if (status === 'connecting' || status === 'idle') return 'Companion に接続しています'
  if (status !== 'connected' || !hello) return 'Companion に接続できません。再接続を待っています'
  const claude = hello.clis.claude
  if (!claude.found)
    return 'Claude Code が見つかりません。入れ方はスレッドタブの Companion の欄にあります'
  if (!claude.loggedIn)
    return 'Claude Code にログインしていません。ターミナルで claude を起動し、/login でログインしてください'
  return null
}

/** Claude Code's own setup guide, for what the install command does not cover. */
export const CLAUDE_SETUP_URL = 'https://code.claude.com/docs/en/setup'

/** The command that installs Claude Code on the Companion's operating system (`process.platform`). */
export function claudeInstallCommand(platform: string | undefined): string {
  return platform === 'win32'
    ? 'irm https://claude.ai/install.ps1 | iex'
    : 'curl -fsSL https://claude.ai/install.sh | bash'
}

/** What to do about it, for the panel's status lines: one short line, or null. */
export function companionHint(): string | null {
  if (companionMissing())
    return 'openfigma-companion を起動すると、エディタが開いて、この PC の Companion とつながります'
  const { status } = companionRuntime
  if (status === 'mismatch') return 'アプリを更新すると直ります'
  if (status === 'unavailable') return '自動でつなぎ直します'
  // A missing or logged-out Claude Code gets its own steps in the panel (`ClaudeSetupSteps`).
  return null
}
