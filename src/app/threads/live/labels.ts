import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { waitingDetail } from './scheduler'

/* How the live threads word what the Companion and the ledger say. */

/** The prefix the Companion gives a state reason while a run waits on a permission box. */
const PERMISSION_REASON = 'permission: '

/** What the box shows of a call: the code for `eval`, otherwise its input. */
export function permissionCode(input: Record<string, unknown>): string {
  if (typeof input.code === 'string') return input.code
  return JSON.stringify(input, null, 2)
}

const STATE_DETAIL: Record<ThreadRecord['state'], string> = {
  pending: '待機',
  active: '実行中',
  awaitingInput: '入力待ち',
  complete: '完了',
  error: 'エラー',
  readOnly: '読み取り専用',
  closed: '閉じた'
}

export function stateDetail(record: ThreadRecord): string {
  const reason = record.stateReason
  if (reason?.startsWith(PERMISSION_REASON))
    return `${reason.slice(PERMISSION_REASON.length)} の許可を待っています`
  const waiting = reason ? waitingDetail(reason) : null
  return waiting ?? reason ?? record.summary ?? STATE_DETAIL[record.state]
}

export function costLabel(usd: number): string {
  return `$${usd.toFixed(2)}`
}

/** How long ago a thread last moved, as the lists write it and order by (`mock/order.ts`). */
export function ageLabel(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'たった今'
  if (minutes < 60) return `${minutes} 分前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 時間前`
  const days = Math.floor(hours / 24)
  return days === 1 ? '昨日' : `${days} 日前`
}

export function seconds(ms: number): string {
  return `${Math.max(1, Math.round(ms / 1000))}s`
}
