import { draftOf, type Draft } from '@open-pencil/core/canvas'
import type { JSXPreviewNode } from '@open-pencil/design-jsx'
import type { SceneGraph } from '@open-pencil/scene-graph'

import { createJSXPreviewController, type PreviewArtifact } from '@/app/ai/preview/controller'
import type { RenderPreviewInput } from '@/app/ai/preview/input'
import { threadAgentWriting } from '@/app/automation/agents'
import type { EditorStore } from '@/app/editor/active-store'
import { drawAgentDraft, dropAgentDraft } from '@/app/editor/edit-playback'
import { threadChatPage, threadsDocumentStore } from '@/app/threads/live/documents'
import { onThreadDraft, type ThreadDraftEvent } from '@/app/threads/live/drafting'

/*
 * Draws what a thread's agent renders while it is still writing it (fork): a whole screen takes
 * the agent half a minute to write, and would otherwise appear all at once after that.
 */

/** The canvas's own work keeps this many times what drawing a draft takes. */
const BUILD_REST = 6
const REDRAW_REST = 20
/** Fonts loading over the network are waited for, not worked on, so they do not count in full. */
const MAX_BUILD_REST_MS = 500
/** A call that hears nothing for this long lost its Companion. */
const SILENT_MS = 60_000

interface DraftTarget {
  graph: SceneGraph
  pageId: string
}

interface ThreadCall {
  store: EditorStore
  threadId: string
  controller: ReturnType<typeof createJSXPreviewController<DraftTarget>>
  silence?: ReturnType<typeof setTimeout>
  /** Its edit began: the draft stays as it is until the edit takes it over. */
  made: boolean
}

const calls = new Map<string, ThreadCall>()

/** Kept, as importing it again waits for the page to be idle, which a busy canvas seldom is. */
const loadDesignJSX = () => import('@open-pencil/core/design-jsx')
let designJSX: ReturnType<typeof loadDesignJSX> | undefined

async function stageDraft(
  store: EditorStore,
  { graph, pageId }: DraftTarget,
  callId: string,
  tree: JSXPreviewNode,
  input: RenderPreviewInput,
  signal: AbortSignal
): Promise<Draft | null> {
  designJSX ??= loadDesignJSX()
  const { stageJSXPreview } = await designJSX
  const staged = await stageJSXPreview(graph, tree, input, pageId, signal)
  const renderer = store.renderer
  if (!staged || !renderer) return null
  await renderer.prepareForExport(staged.graph, pageId, staged.nodeIds)
  signal.throwIfAborted()
  return draftOf(graph, staged, callId)
}

function draftController(store: EditorStore, threadId: string, callId: string) {
  let quietUntil = 0
  let begun = false
  const isCurrent = ({ graph, pageId }: DraftTarget) =>
    store.graph === graph && graph.getNode(pageId)?.type === 'CANVAS'
  return createJSXPreviewController<DraftTarget>({
    capture() {
      const pageId = threadChatPage(threadId.replace(/^t_/, ''))
      return pageId ? { graph: store.graph, pageId } : null
    },
    isCurrent,
    async build(target, tree, input, signal): Promise<PreviewArtifact | null> {
      // One written over a layer turns that layer into it once it is made.
      if (input.replace_id !== undefined || target.pageId !== store.state.currentPageId) return null
      const began = performance.now()
      if (began < quietUntil || calls.get(callId)?.made !== false) return null
      let draft: Draft | null = null
      try {
        draft = await stageDraft(store, target, callId, tree, input, signal)
      } catch (error) {
        // Half-written JSX may name what is not there yet; the last draft stays meanwhile.
        console.debug('[threads] draft', error)
      }
      const ended = performance.now()
      quietUntil = ended + Math.min(MAX_BUILD_REST_MS, (ended - began) * BUILD_REST)
      if (!draft) return null
      const drawn = draft
      return {
        show() {
          if (calls.get(callId)?.made !== false) return
          const agent = threadAgentWriting(store, threadId, target.pageId)
          const shown = drawAgentDraft(store, callId, drawn, agent)
          // From there on its hand leads the cursor.
          if (shown?.at && !begun) threadAgentWriting(store, threadId, target.pageId, shown.at)
          begun ||= shown?.at != null
          if (shown) quietUntil = Math.max(quietUntil, performance.now() + shown.cost * REDRAW_REST)
        },
        dispose: () => dropAgentDraft(store, callId, drawn)
      }
    }
  })
}

function end(callId: string): void {
  const call = calls.get(callId)
  if (!call) return
  calls.delete(callId)
  clearTimeout(call.silence)
  call.controller.clear()
}

/** The call `callId` is being made: its layers are the document's from here on. */
export function settleThreadDraft(callId: string | undefined): void {
  const call = callId === undefined ? undefined : calls.get(callId)
  if (call) call.made = true
}

function write({ documentId, threadId, callId, text }: ThreadDraftEvent & { type: 'delta' }): void {
  let call = calls.get(callId)
  if (!call) {
    const store = threadsDocumentStore(documentId)
    if (!store) return
    const controller = draftController(store, threadId, callId)
    controller.start(callId)
    call = { store, threadId, controller, made: false }
    calls.set(callId, call)
  }
  clearTimeout(call.silence)
  call.silence = setTimeout(() => end(callId), SILENT_MS)
  call.controller.delta(callId, text)
}

export function listenToThreadDrafts(): void {
  onThreadDraft((event) => {
    if (event.type === 'delta') write(event)
    else if (event.type === 'end') end(event.callId)
    else for (const [callId, call] of calls) if (call.threadId === event.threadId) end(callId)
  })
}
