/**
 * How threads on one layer are ordered, and which state its badge shows: what needs you first,
 * then what runs, then what waits its turn, then what is done, newest first within each.
 */
import type { MockLine, MockThread, MockThreadState } from './store'

const URGENCY: Record<MockThreadState, number> = {
  awaitingInput: 0,
  error: 1,
  active: 2,
  pending: 3,
  complete: 4,
  stopped: 4,
  readOnly: 5,
  closed: 6
}

/** Minutes since the thread last moved, read from its label ('たった今', '5 分前', '昨日', '3 日前'). */
function ageMinutes(label: string): number {
  if (label.startsWith('たった今')) return 0
  if (label.startsWith('昨日')) return 24 * 60
  const n = Number(label.match(/\d+/)?.[0] ?? 0)
  if (label.includes('分')) return n
  if (label.includes('時間')) return n * 60
  if (label.includes('日')) return n * 24 * 60
  return Number.MAX_SAFE_INTEGER
}

export function byUrgency(threads: MockThread[]): MockThread[] {
  return threads.toSorted(
    (a, b) =>
      URGENCY[a.state] - URGENCY[b.state] ||
      ageMinutes(a.updatedAtLabel) - ageMinutes(b.updatedAtLabel)
  )
}

/** The state a badge shows for its threads: the most urgent one. */
export function mostUrgent(threads: MockThread[]): MockThreadState {
  return threads.reduce<MockThreadState>(
    (best, t) => (URGENCY[t.state] < URGENCY[best] ? t.state : best),
    'closed'
  )
}

/** The messages a search hit, newest first. */
export function searchHits(thread: MockThread, needle: string): MockLine[] {
  if (!needle) return []
  return thread.lines
    .filter((line) => line.role !== 'system' && line.text?.toLowerCase().includes(needle))
    .reverse()
}
