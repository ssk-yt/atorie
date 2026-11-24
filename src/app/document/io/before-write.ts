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

/** Runs it for `graph`; a failure leaves the write to go on. */
export async function settleBeforeFigWrite(graph: SceneGraph): Promise<void> {
  await listener?.(graph).catch((error: unknown) =>
    console.warn('[document] could not settle the document before writing it:', error)
  )
}
