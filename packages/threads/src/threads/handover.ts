import type { Warm } from './process-io'

/*
 * A thread a person handed over to another agent (fork): the conversation says so, but the CLI's
 * transcript does not, so the new agent hears it before its first message, once.
 */

/** What the new agent is told before the first message after a handover; empty without one. */
export function handoverPreface(warm: Warm): string {
  const { handover } = warm
  if (!handover) return ''
  warm.handover = null
  return `(このスレッドは、${handover.from} からあなた(${handover.to})に引き継がれました。ここより前の返事は ${handover.from} のものです。あなたとして続けてください)`
}
