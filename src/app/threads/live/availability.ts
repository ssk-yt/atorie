import { compact } from 'es-toolkit'

import { CLI_LABELS, type CLIName, type CLIStatus } from '@open-pencil/threads/protocol'

import type { EditorStore } from '@/app/editor/active-store'
import { isTauri } from '@/app/tauri/env'
import { remoteCompanion } from '@/app/threads/companion/remote'
import {
  companionMissing,
  companionRuntime,
  directsAgents,
  readyCLIs,
  REMOTE_UNREACHED
} from '@/app/threads/companion/runtime'

/*
 * Whether this machine can run a thread now, and if not why, in words (03 §2.1, §2.3). Threads
 * stay readable either way: only sending waits.
 */

/** What the Companion found of a CLI, in a few words. */
export function cliSummary(status: CLIStatus): string {
  if (!status.found) return '見つかりません'
  if (!status.loggedIn) return '未ログイン'
  return compact([status.version, status.apiKey ? 'API キー' : status.plan]).join(' · ')
}

/** Why a CLI cannot run a thread on the Companion's machine, or null when it can. */
export function cliProblem(cli: CLIName): string | null {
  const status = companionRuntime.hello?.clis[cli]
  if (!status?.found) return `${CLI_LABELS[cli]} が見つかりません`
  return status.loggedIn ? null : `${CLI_LABELS[cli]} にログインしていません`
}

/**
 * Why a message cannot be sent from this machine now, or null when it can. `store` is the
 * document's tab: only someone who may edit the document directs its agents (03 §2.8). `cli` is
 * what the thread runs on.
 */
export function sendBlockedReason(
  store?: Pick<EditorStore, 'state'>,
  cli: CLIName = 'claude'
): string | null {
  if (store?.state.hostRestrictions.readOnly) return 'この文書を編集できる人だけが指示できます'
  if (companionMissing()) return 'この PC の Companion とつないでいないので、指示を送れません'
  const { status, hello } = companionRuntime
  if (status === 'mismatch') return 'アプリと Companion の版が合いません。アプリを更新してください'
  if (status === 'connecting' || status === 'idle') return 'Companion に接続しています'
  if (status !== 'connected' || !hello) return 'Companion に接続できません。再接続を待っています'
  const problem = cliProblem(cli)
  if (!problem) return null
  if (readyCLIs().length > 0) return `${problem}。ほかのモデルを選ぶと送れます`
  return hello.clis[cli]?.found
    ? `${problem}。ターミナルで ${CLI_SETUP[cli].login} を実行して、ログインしてください`
    : `${problem}。入れ方はスレッドタブの Companion の欄にあります`
}

/**
 * What stands where the composer would be on a device that cannot direct agents (fork): how to
 * reach the account's Companion when it has one, else nothing. Null where the composer shows.
 */
export function composerStandIn(): { note: string | null } | null {
  if (directsAgents()) return null
  const { status } = companionRuntime
  return { note: remoteCompanion.known && status === 'unavailable' ? REMOTE_UNREACHED : null }
}

/** How each CLI is installed and logged in to, and its own guide for the rest. */
export const CLI_SETUP: Record<
  CLIName,
  { install: string; windows: string; login: string; guide: string }
> = {
  claude: {
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    windows: 'irm https://claude.ai/install.ps1 | iex',
    login: 'claude auth login',
    guide: 'https://code.claude.com/docs/en/setup'
  },
  codex: {
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    windows: 'irm https://chatgpt.com/codex/install.ps1 | iex',
    login: 'codex login',
    guide: 'https://developers.openai.com/codex/cli'
  },
  agy: {
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    windows: 'irm https://antigravity.google/cli/install.ps1 | iex',
    login: 'agy',
    guide: 'https://antigravity.google/docs/cli'
  }
}

/** The command that installs a CLI on the Companion's operating system (`process.platform`). */
export function installCommand(cli: CLIName, platform: string | undefined): string {
  return platform === 'win32' ? CLI_SETUP[cli].windows : CLI_SETUP[cli].install
}

/** What to do about it, for the panel's status lines: one short line, or null. */
export function companionHint(): string | null {
  if (companionMissing())
    return isTauri()
      ? 'Atorie を開き直すと、つながります'
      : 'デスクトップ版の Atorie なら、この PC の Claude Code などに指示を送れます'
  const { status } = companionRuntime
  if (status === 'mismatch') return 'アプリを更新すると直ります'
  if (status === 'unavailable')
    return remoteCompanion.known ? REMOTE_UNREACHED : '自動でつなぎ直します'
  // Where no CLI is ready, the panel has the steps of its own (`CLISetupSteps`).
  return null
}
