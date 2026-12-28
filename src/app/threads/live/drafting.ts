/*
 * What a thread's agent is writing (fork), for the canvas to draw before the call is made. The
 * canvas's side depends on threads, so it takes these here rather than being called.
 */
export type ThreadDraftEvent =
  | { type: 'delta'; documentId: string; threadId: string; callId: string; text: string }
  /** The call was answered. */
  | { type: 'end'; callId: string }
  /** The thread's run ended, and with it whatever it was writing. */
  | { type: 'rest'; threadId: string }

let listener: ((event: ThreadDraftEvent) => void) | undefined

export function onThreadDraft(take: (event: ThreadDraftEvent) => void): void {
  listener = take
}

export function reportThreadDraft(event: ThreadDraftEvent): void {
  listener?.(event)
}
