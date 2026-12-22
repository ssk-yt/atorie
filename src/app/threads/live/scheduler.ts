import { useIntervalFn } from '@vueuse/core'
import * as v from 'valibot'

import { CLI_LABELS, cliNameSchema, type CLIName } from '@open-pencil/threads/protocol'

import type { CompanionClient } from '@/app/threads/companion/client'
import { companionRuntime } from '@/app/threads/companion/runtime'
import { SCHEDULER } from '@/app/threads/mock/store'

/** The usage limits the left panel shows (05 §3.1), in order, by the CLI's window names. */
const WINDOWS: { window: string; label: string }[] = [
  { window: '5h', label: '5 時間' },
  { window: '7d', label: '7 日' },
  { window: '7d:opus', label: 'Opus · 7 日' },
  { window: '7d:sonnet', label: 'Sonnet · 7 日' }
]
/** How often the time to a reset is written again. */
const REDRAW_MS = 60_000

const rateLimitSchema = v.object({
  cli: cliNameSchema,
  window: v.string(),
  status: v.string(),
  utilization: v.optional(v.number()),
  resetsAt: v.optional(v.string())
})

const limits = new Map<CLIName, Map<string, { utilization: number; resetsAt?: number }>>()
// The time to a reset is written again while any limit is shown.
const redraw = useIntervalFn(() => render(), REDRAW_MS, { immediate: false })

/** "40m", "1h40m", "3 日": how long until a limit resets, as the panel writes it. */
export function resetsInLabel(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60)
    return `${Math.floor(minutes / 60)}h${minutes % 60 ? `${minutes % 60}m` : ''}`
  return `${Math.round(minutes / (24 * 60))} 日`
}

function render() {
  SCHEDULER.providers = cliNameSchema.options.flatMap((cli) => {
    const shown = limitsOf(cli)
    if (shown.length === 0) return []
    return [{ id: cli, name: CLI_LABELS[cli], installed: true, limits: shown }]
  })
}

/** A CLI's limits as the panel shows them, in order. */
function limitsOf(cli: CLIName) {
  return WINDOWS.flatMap(({ window, label }) => {
    const limit = limits.get(cli)?.get(window)
    if (!limit) return []
    const resetsIn = limit.resetsAt === undefined ? '' : resetsInLabel(limit.resetsAt - Date.now())
    return [{ label, used: Math.round(limit.utilization * 100), resetsIn }]
  })
}

/** A usage limit the Companion reported (03 §2.6 `rateLimit`). */
function noteRateLimit(params: unknown) {
  const parsed = v.safeParse(rateLimitSchema, params)
  if (!parsed.success) return
  // A limit without a number has nothing to draw.
  const { cli, window, utilization, resetsAt } = parsed.output
  if (utilization === undefined) return
  const known = limits.get(cli) ?? new Map<string, { utilization: number; resetsAt?: number }>()
  known.set(window, {
    utilization,
    ...(resetsAt === undefined ? {} : { resetsAt: Date.parse(resetsAt) })
  })
  limits.set(cli, known)
  render()
  if (!redraw.isActive.value) redraw.resume()
}

/** Keeps the panel's scheduler line and usage limits in step with the Companion (05 §3.1). */
export function followScheduler(client: CompanionClient) {
  client.on('rateLimit', noteRateLimit)
  const ceiling = companionRuntime.hello?.limits.maxParallel
  if (ceiling) SCHEDULER.ceiling = ceiling
}

/** How many runs this machine has going, as the panel counts them. */
export function setRunning(count: number) {
  SCHEDULER.running = count
}

/** The most threads this machine runs at once (05 §11.1), kept by the Companion. */
export async function setLiveCeiling(client: CompanionClient, maxParallel: number) {
  const answer = v.safeParse(
    v.object({ settings: v.object({ maxParallel: v.number() }) }),
    await client.request('settings.set', { maxParallel })
  )
  if (!answer.success) return
  SCHEDULER.ceiling = answer.output.settings.maxParallel
  if (companionRuntime.hello) companionRuntime.hello.limits.maxParallel = SCHEDULER.ceiling
}

/** A waiting run's reason, in words (02 §2.2: the queue, memory, or a spent usage limit). */
export function waitingDetail(reason: string): string | null {
  const queue = /^waiting: queue (\d+)$/.exec(reason)
  if (queue) return `順番待ち(${queue[1]} 番目)`
  if (reason === 'waiting: memory') return 'メモリの空き待ち'
  const limit = /^waiting: rateLimit (.+)$/.exec(reason)
  if (limit?.[1])
    return `利用枠の回復待ち(あと ${resetsInLabel(Date.parse(limit[1]) - Date.now())})`
  return null
}
