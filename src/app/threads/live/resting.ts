/*
 * A thread's agent on the canvas rests when its run ends, or its last exchange is taken back
 * (fork): its cursor leaves with the run, rather than when its idle timer runs out. The canvas's
 * agents are the automation bridge's (`src/app/automation/agents.ts`), which answers here.
 */

let rest: ((threadId: string) => void) | null = null

/** Who rests a thread's agent: the automation bridge, once it shows agents. */
export function onThreadAgentRest(listener: (threadId: string) => void): void {
  rest = listener
}

/** The thread's agent rests on the canvas now. */
export function restThreadAgentNow(threadId: string): void {
  rest?.(threadId)
}
