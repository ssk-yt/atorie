import { colorToHex } from '@open-pencil/scene-graph/color'
import {
  BROWSER_DOWNLOADING,
  COMPACTING,
  LINES_WAITING,
  RUNNER_LOST,
  type ThreadRecord
} from '@open-pencil/threads/protocol'

import type { MockThreadState } from '@/app/threads/mock/store'

import type { ThreadsRoom } from './room'
import { waitingDetail } from './scheduler'

/* How the live threads word what the Companion and the ledger say. */

/** The prefix the Companion gives a state reason while a run waits on a permission box. */
const PERMISSION_REASON = 'permission: '

/** What the Companion asks about when this machine has no browser to open a page with. */
export const BROWSER_INSTALL = 'browser_install'

/** What a thread waits for, by the tool its box asks about. */
export function waitsFor(tool: string): string {
  return tool === BROWSER_INSTALL
    ? 'ブラウザのダウンロードの許可を待っています'
    : `${tool} の許可を待っています`
}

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

/** Why a thread copied with its document stopped, if it was going (06 §2.5). */
export const COPIED_REASON = 'copied'

/**
 * A thread's state as its mark shows it (fork): one whose last run someone stopped is complete in
 * the shared record, which older apps read, but is shown apart so it is not taken as done. A run
 * taken back left nothing, so the one before it says.
 */
export function shownState(record: ThreadRecord, room: ThreadsRoom | null): MockThreadState {
  if (record.state !== 'complete') return record.state
  const last = room?.runs(record.id).findLast((run) => !run.reverted)
  return last?.result === 'interrupted' ? 'stopped' : 'complete'
}

export function stateDetail(record: ThreadRecord): string {
  const reason = record.stateReason
  // Its run stopped with the machine running it gone, or taken over (01 FR-H11).
  if (reason === RUNNER_LOST) return '実行していたマシンが離れたので止まりました'
  if (reason === BROWSER_DOWNLOADING) return 'ページを見るブラウザをダウンロード中(約 200MB)'
  if (reason === COMPACTING) return 'コンテキストを圧縮中'
  if (reason === LINES_WAITING) return '会話の一部をまだ保存できていません。自動で保存し直します'
  if (reason === COPIED_REASON) return '複製したため止めました'
  if (reason?.startsWith(PERMISSION_REASON)) return waitsFor(reason.slice(PERMISSION_REASON.length))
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

/** The words for a layer's field a conflict names (05 §6.3); others go by their own name. */
const FIELD_LABELS: Record<string, string> = {
  fills: '塗り',
  strokes: '線',
  effects: 'エフェクト',
  opacity: '不透明度',
  visible: '表示',
  name: '名前',
  text: '文字',
  x: '位置 X',
  y: '位置 Y',
  width: '幅',
  height: '高さ',
  rotation: '回転',
  cornerRadius: '角の丸み',
  fontSize: '文字の大きさ',
  itemSpacing: '間隔',
  layer: 'レイヤー',
  children: '並び',
  variable: '変数'
}

export function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field
}

const VALUE_LENGTH = 24

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** A color as `#RRGGBB`, when `value` is one or a paint list starting with a solid color. */
function colorOf(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : value
  const color = isRecord(first) && isRecord(first.color) ? first.color : first
  if (!isRecord(color)) return null
  const { r, g, b } = color
  if (typeof r !== 'number' || typeof g !== 'number' || typeof b !== 'number') return null
  return colorToHex({ r, g, b, a: 1 })
}

/** A value a conflict shows, in a few characters. */
export function valueLabel(value: unknown): string {
  if (value === null || value === undefined) return 'なし'
  if (typeof value === 'number') return String(Math.round(value * 100) / 100)
  if (typeof value === 'boolean') return value ? 'オン' : 'オフ'
  if (typeof value === 'string')
    return value.length > VALUE_LENGTH ? `${value.slice(0, VALUE_LENGTH)}…` : value
  const color = colorOf(value)
  if (color) return color
  if (Array.isArray(value)) return `${value.length} 件`
  return '…'
}
