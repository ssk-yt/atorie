import type { SceneGraph } from '@open-pencil/scene-graph'

/**
 * What runs just before a document is written as a `.fig` (fork): threads settle which document
 * they belong to and refresh the file's copy of them, so the file written carries them as they are.
 */
type BeforeFigWrite = (graph: SceneGraph) => Promise<void>

let listener: BeforeFigWrite | null = null

/** Sets what runs before each `.fig` write; one listener. */
export function onBeforeFigWrite(next: BeforeFigWrite): void {
  listener = next
}

/** What to tell as a document starts to be written, by its graph. */
const starting = new WeakMap<SceneGraph, Set<() => void>>()

/** Calls `handler` as each save of `graph` starts, before it reads any of it; returns the unsubscribe. */
export function onFigWriteStart(graph: SceneGraph, handler: () => void): () => void {
  const handlers = starting.get(graph) ?? new Set()
  starting.set(graph, handlers.add(handler))
  return () => handlers.delete(handler)
}

/** Runs it for `graph`; a failure leaves the write to go on. */
export async function settleBeforeFigWrite(graph: SceneGraph): Promise<void> {
  for (const handler of starting.get(graph) ?? []) handler()
  await listener?.(graph).catch((error: unknown) =>
    console.warn('[document] could not settle the document before writing it:', error)
  )
}
