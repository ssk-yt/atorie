import { RoomTooLargeError } from '#headless/relay'
import {
  canEdit,
  joinDocumentRoom,
  OutdatedDocumentError,
  roomTicket,
  type DocumentRoom
} from '#headless/room'

import { downloadCloudDocument, type CloudAPIClient } from '@open-pencil/cloud/client'
import { createEditor, executeAtomicTool, type Editor } from '@open-pencil/core'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { FigmaAPI, graphOf } from '@open-pencil/core/figma-api'
import { BUILTIN_IO_FORMATS, IORegistry } from '@open-pencil/core/io'
import {
  createCanvasKitRasterCodec,
  headlessRenderer,
  headlessRenderNodes
} from '@open-pencil/core/io/formats/raster'
import { prepareGraphFonts } from '@open-pencil/core/text'
import {
  isAtomicTool,
  toolChangesDocument,
  toolFailure,
  type ToolDef
} from '@open-pencil/core/tools'

const io = new IORegistry(BUILTIN_IO_FORMATS)
/** How long a call waits for the Cloud before it says the design may be out of date. */
const CURRENT_TIMEOUT_MS = 30_000
/** How deep a call's arguments are searched for the layers they name. */
const MAX_ARGS_DEPTH = 4
const LAYER_ID = /^[\w-]+:[\w:;-]+$/
const MAX_LAYER_ID_LENGTH = 200

/** Ends a recorded edit whose tool answered with an error, so the edit is rolled back. */
class ToolAnsweredError extends Error {
  override readonly name = 'ToolAnsweredError'
  constructor(readonly answer: unknown) {
    super('The tool answered with an error')
  }
}

const isToolError = (result: unknown) =>
  typeof result === 'object' && result !== null && 'error' in result

/** The strings in a call's arguments that could be layer IDs, in the order they come. */
export function namedLayers(value: unknown, depth = 0): string[] {
  if (typeof value === 'string')
    return value.length <= MAX_LAYER_ID_LENGTH && LAYER_ID.test(value) ? [value] : []
  if (typeof value !== 'object' || value === null || depth >= MAX_ARGS_DEPTH) return []
  return Object.values(value).flatMap((entry) => namedLayers(entry, depth + 1))
}

export type OpenDocumentOptions = {
  cloud: CloudAPIClient
  documentId: string
  agentName: string
  createSocket?: (url: string) => WebSocket
  /** Whether the document was found too large for its live room, which is then not tried again. */
  storedOnly?: boolean
}

/** Why a document that outgrew its live room is view-only here. */
const TOO_LARGE = 'too-large-for-live-editing'
const VIEW_ONLY: Record<string, string> = {
  'storage-limit': 'This document is view-only while its owner is over their storage limit',
  [TOO_LARGE]:
    'This document is too large for live editing, so here it can only be read, as it was last saved. Edit it in Atorie.'
}

/**
 * Stands in for the live room of a document too large for one. Its tabs save straight to the
 * stored file then (`leaveRefusedRoom` in the app), so that file is the document.
 */
function storedDocument(name: string): DocumentRoom {
  return {
    current: async () => undefined,
    images: {
      hasRef: () => false,
      share: () => false,
      settled: async () => undefined,
      load: async () => undefined
    },
    name: () => name,
    unsaved: () => false,
    leave: async () => undefined
  }
}

/** How often a document is opened again because it was saved while it was on its way. */
const OPEN_ATTEMPTS = 4

/**
 * Opens a Cloud document's stored file and follows its live room, ready for tools to run on. One
 * too large for a room of its layers gets a room of changes (`docs/07` §9.1); where the Cloud has
 * none, it is read from the stored file alone.
 */
export async function openCloudDocument(options: OpenDocumentOptions): Promise<CloudDocument> {
  let { storedOnly } = options
  for (let attempt = 1; ; attempt++) {
    try {
      return await openDocumentOnce({ ...options, storedOnly })
    } catch (error) {
      if (attempt === OPEN_ATTEMPTS) throw error
      if (error instanceof RoomTooLargeError) storedOnly = !(await startChangesRoom(options, error))
      else if (!(error instanceof OutdatedDocumentError)) throw error
    }
  }
}

/** Whether the document has a room of changes now, in place of the one `error` says it outgrew. */
async function startChangesRoom(
  { cloud, documentId }: OpenDocumentOptions,
  { roomId }: RoomTooLargeError
): Promise<boolean> {
  try {
    await cloud.startChangesRoom(documentId, roomId)
    return true
  } catch (error) {
    process.stderr.write(`[atorie] no live room for this document: ${String(error)}\n`)
    return false
  }
}

async function openDocumentOnce(options: OpenDocumentOptions) {
  const { cloud, documentId } = options
  const [download, ticket] = await Promise.all([
    cloud.getDocument(documentId),
    roomTicket(cloud, documentId)
  ])
  const { document } = download
  const bytes = await downloadCloudDocument(download, fetch)
  const { graph } = await io.readDocument({
    name: document.kind === 'board' ? 'document.jam' : 'document.fig',
    data: bytes
  })
  const [ck, renderer] = await Promise.all([getCanvasKit(), headlessRenderer()])
  const editor: Editor = createEditor({
    graph,
    getViewportSize: () => ({ width: 1440, height: 900 })
  })
  let ended: string | null = null
  let fontsStale = true

  /** Points the process's one renderer, which keeps shapes by layer ID, at this document. */
  function takeRenderer() {
    renderer.nodePaths.clear()
    renderer.invalidateAllPictures()
    editor.setCanvasKit(ck, renderer)
  }

  takeRenderer()
  const holdsChanges = ticket.roomFormat === 'changes'
  const storedOnly = options.storedOnly === true && !holdsChanges
  async function join() {
    // Such a room leaves out what the file has, so the file has to be here whole.
    if (holdsChanges) {
      for (const page of editor.graph.getPages(true)) await editor.loadPageNodes(page.id)
    }
    return joinDocumentRoom({
      editor,
      cloud,
      documentId,
      documentName: document.name,
      ticket,
      revision: download.revisionId,
      agentName: options.agentName,
      onEnded: (reason) => {
        ended = reason
      },
      createSocket: options.createSocket
    })
  }
  const room = storedOnly
    ? storedDocument(document.name)
    : await join().catch((error: unknown) => {
        editor.dispose()
        throw error
      })
  const editable = canEdit(ticket) && !storedOnly
  const readOnlyReason = storedOnly ? TOO_LARGE : ticket.readOnly
  if (!editable) editor.setReadOnly(true)
  const stopWatching = [
    editor.onEditorEvent('node:created', () => {
      fontsStale = true
    }),
    editor.onEditorEvent('node:updated', () => {
      fontsStale = true
    })
  ]

  /** The page calls work on until one names another: where the last call left it. */
  async function currentPage(): Promise<string> {
    const pages = editor.graph.getPages()
    if (pages.some((page) => page.id === editor.state.currentPageId))
      return editor.state.currentPageId
    if (pages.length === 0) throw new Error('The document has no pages')
    await editor.switchPage(pages[0].id)
    return pages[0].id
  }

  /**
   * Loads the pages of the layers a call names, as pages load when a tab visits them, and returns
   * the page the first of them is on.
   */
  async function loadNamedLayers(args: Record<string, unknown>): Promise<string | undefined> {
    let first: string | undefined
    for (const id of namedLayers(args)) {
      const page = editor.graph.getNode(id)
        ? editor.graph.pageOf(id)
        : await editor.pageHoldingNode(id)
      if (!page) continue
      await editor.preparePageNodes(page)
      first ??= page
    }
    return first
  }

  async function targetPage(args: Record<string, unknown>, pageId: string | undefined) {
    if (pageId !== undefined && editor.graph.getNode(pageId)?.type !== 'CANVAS')
      throw new Error(`Page "${pageId}" is not in this document; list_pages names its pages`)
    const named = await loadNamedLayers(args)
    const target = pageId ?? named ?? (await currentPage())
    await editor.preparePageNodes(target)
    return target
  }

  /** Loads the fonts the page draws in; one that fails to load leaves its text in a stand-in. */
  async function loadFonts(pageId: string) {
    const page = editor.graph.getNode(pageId)
    if (!page || !fontsStale) return
    try {
      const { changed } = await prepareGraphFonts(editor.graph, page.childIds)
      if (changed) renderer.invalidateNodesForFonts(editor.graph, page.childIds)
      fontsStale = false
    } catch (error) {
      process.stderr.write(`[atorie] could not load fonts: ${String(error)}\n`)
    }
  }

  function figmaAt(pageId: string): FigmaAPI {
    const api = new FigmaAPI(editor.graph, {
      loadPage: async (id) => {
        await editor.preparePageNodes(id)
      },
      pageOfNode: (id) => editor.pageHoldingNode(id),
      flushComponentSync: () => editor.flushComponentSync(),
      renderer: () => renderer
    })
    api.currentPage = api.wrapNode(pageId)
    api.exportImage = (nodeIds, opts) =>
      headlessRenderNodes(editor.graph, opts.pageId ?? api.currentPageId, nodeIds, opts)
    api.rasterCodec = createCanvasKitRasterCodec(ck)
    return api
  }

  /** The page a call writes to: a parent or a replaced layer may be on another than the call's. */
  function writtenPage(figma: FigmaAPI, args: Record<string, unknown>): string {
    const id = args.replace_id ?? args.parent_id
    const page = typeof id === 'string' ? graphOf(figma).pageOf(id) : undefined
    return page ?? figma.currentPageId
  }

  /** Runs an edit as one undo step, as the app's `runEditorTool` does. */
  async function edit(figma: FigmaAPI, def: ToolDef, args: Record<string, unknown>) {
    try {
      await def.loadFonts(figma, args)
    } catch (error) {
      return toolFailure(error)
    }
    if (isAtomicTool(def)) return executeAtomicTool(editor, figma, def, args, { label: 'Agent' })
    const pageId = writtenPage(figma, args)
    try {
      const { result, relayout } = await editor.recordEditAsync(
        { label: `Agent: ${def.name}`, pageId },
        () =>
          editor.runMutationWithLayout(async () => {
            const answer = await def.execute(figma, args)
            if (isToolError(answer)) throw new ToolAnsweredError(answer)
            return answer
          }, pageId)
      )
      await loadFonts(pageId)
      relayout()
      return result
    } catch (error) {
      if (error instanceof ToolAnsweredError) return error.answer
      throw error
    }
  }

  /** Waits until an edit has left for the room, with the images it added. */
  async function delivered() {
    // The edit's events are sent in a microtask of their own.
    await Promise.resolve()
    await room.images.settled()
    try {
      await room.current(CURRENT_TIMEOUT_MS)
    } catch (error) {
      throw new Error(
        'The edit was made here but has not reached Atorie Cloud, and is sent once it answers. ' +
          'Do not repeat it; read the document again first.',
        { cause: error }
      )
    }
  }

  return {
    id: documentId,
    permission: editable ? ticket.permission : ('view' as const),
    readOnlyReason,
    storedOnly,
    name: room.name,
    pages: () => editor.graph.getPages().map(({ id, name }) => ({ id, name })),
    currentPageId: () => editor.state.currentPageId,
    /** Why the room is over, when it is: the document has to be opened again. */
    ended: () => ended,
    unsaved: room.unsaved,
    /** Whether the stored file this reads was saved again since, so it has to be opened anew. */
    outdated: async () =>
      storedOnly && (await cloud.getDocument(documentId)).revisionId !== download.revisionId,
    takeRenderer,
    /** Runs one tool on the document as everyone sees it now. */
    async call(def: ToolDef, args: Record<string, unknown>, pageId?: string) {
      if (toolChangesDocument(def) && !editable)
        throw new Error(
          VIEW_ONLY[readOnlyReason ?? ''] ?? 'You can only view this document, not edit it'
        )
      await room.current(CURRENT_TIMEOUT_MS)
      await room.images.load()
      const target = await targetPage(args, pageId)
      await loadFonts(target)
      const figma = figmaAt(target)
      const result = def.mutates ? await edit(figma, def, args) : await def.execute(figma, args)
      if (figma.currentPageId !== target) await editor.switchPage(figma.currentPageId)
      if (toolChangesDocument(def)) await delivered()
      return { result, pageId: figma.currentPageId }
    },
    /** Takes back or makes again this agent's last edit; the history holds nobody else's. */
    async step(direction: 'undo' | 'redo') {
      await room.current(CURRENT_TIMEOUT_MS)
      const undoing = direction === 'undo'
      if (undoing ? !editor.undo.canUndo : !editor.undo.canRedo)
        return { applied: false, label: null }
      const label = undoing ? editor.undo.undoLabel : editor.undo.redoLabel
      if (undoing) editor.undoAction({ exact: true })
      else editor.redoAction({ exact: true })
      await delivered()
      return { applied: true, label }
    },
    async close() {
      for (const stop of stopWatching) stop()
      await room.leave()
      editor.dispose()
    }
  }
}

export type CloudDocument = Awaited<ReturnType<typeof openDocumentOnce>>
