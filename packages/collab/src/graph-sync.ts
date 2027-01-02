import { isEmptyObject, isEqual, omit, pickBy } from 'es-toolkit'
import * as Y from 'yjs'

import type { SceneGraph } from '@open-pencil/scene-graph'
import { TRANSFORM_FIELDS } from '@open-pencil/scene-graph/fields'
import { siblingOrderKeys } from '@open-pencil/scene-graph/order-keys'
import { layerImageHashes } from '@open-pencil/scene-graph/transfer'

import type { CollabEditor } from './editor'
import {
  decodeNodeFromYjs,
  DOCUMENT_NODE_FIELDS,
  syncEncodedNodeToYMap,
  textShapeBytes,
  withFileTextShapes
} from './node-codec'
import {
  claimRoot,
  markTreeFormat,
  readRoot,
  wasDeletedFromRoom,
  writeOrderKey,
  writePage,
  writeParentEntry,
  writeRootEntries,
  type YNodes
} from './shared-tree/fields'
import { nodeTreeRecords } from './shared-tree/records'
import {
  addEditedFields,
  applySharedTree,
  createLocalEdit,
  createSharedTree,
  dropLoadedLayers,
  isLocalEditEmpty,
  keepSharedLayers,
  mergeLocalEdit,
  pageOf,
  recordLocalLayers,
  writeLocalPlacement,
  type LocalEdit,
  type SharedTree
} from './shared-tree/sync'

type YImages = Y.Map<Uint8Array>

/**
 * How much of a stored document's text shapes its room takes. Past this they stay in the file,
 * which everyone in the room has opened: a room holds 20 MiB (`CLOUDFLARE_MAXIMUM_ROOM_BYTES`), and
 * the shapes of 850 texts took 70, so a room started from that file was refused. Nearly 8 MiB of
 * them, which rooms took once, left another room half full before anyone edited it.
 */
const MAX_FILE_SHAPE_BYTES = 1024 * 1024

type GraphBindingOptions = {
  editor: CollabEditor
  getYdoc: () => Y.Doc | null
  getYnodes: () => YNodes | null
  getSuppressGraphSync: () => boolean
  syncLocalEdit: (edit: LocalEdit) => void
}

type YjsObserverOptions = {
  editor: CollabEditor
  ynodes: YNodes
  yimages: YImages
  /** Whether the room names an image by reference, which keeps it when its bytes leave. */
  hasImageRef?: (name: string) => boolean
  getSuppressYjsEvents: () => boolean
  setSuppressGraphSync: (value: boolean) => void
  applyYjsToGraph: (events: Y.YEvent<Y.Map<unknown>>[]) => void
}

type YjsGraphSyncOptions = {
  getEditor: () => CollabEditor
  getYdoc: () => Y.Doc | null
  getYnodes: () => YNodes | null
  getYimages: () => YImages | null
  /** Takes an image a layer uses to share some other way; false writes its bytes into the room. */
  shareImage?: (name: string, bytes: Uint8Array) => boolean
  setSuppressYjsEvents: (value: boolean) => void
  /** Whether everyone in the room opens the document's stored file, as a Cloud document's do. */
  fromStoredFile?: boolean
  /**
   * Called after the room's layers reach the graph, which may have removed some, such as the page
   * the editor shows.
   */
  onApplied?: () => void
}

function logCollabSyncError(context: string, error: unknown) {
  console.error(`[Collab] ${context}:`, error)
}

/**
 * Collects the graph events of one edit and syncs them once, after the edit, in one Yjs
 * transaction, so a move writes its parent entry and order key against the final layer order.
 */
export function bindCollabGraphEvents({
  editor,
  getYdoc,
  getYnodes,
  getSuppressGraphSync,
  syncLocalEdit
}: GraphBindingOptions) {
  let edit = createLocalEdit()
  let bound = true

  function record(update: (pending: LocalEdit) => void) {
    // A read-only document makes no edits of its own; what changes it is the room's.
    if (editor.isReadOnly() || getSuppressGraphSync() || !getYdoc() || !getYnodes()) return
    if (isLocalEditEmpty(edit)) queueMicrotask(flush)
    update(edit)
  }

  /** Whether the graph is taking what its file holds, or laying that out, rather than an edit. */
  const isLoading = () =>
    editor.graph.isApplyingImportedState || editor.graph.isApplyingDerivedLayout

  /** Records a layer loading or an edit changed; an edit counts whichever of them came first. */
  function recordLayer(id: string, update: (pending: LocalEdit, loading: boolean) => void) {
    const loading = isLoading()
    record((pending) => {
      if (!loading) pending.loaded.delete(id)
      else if (!pending.changed.has(id) && !pending.placed.has(id)) pending.loaded.add(id)
      update(pending, loading)
    })
  }

  function flush() {
    const pending = edit
    edit = createLocalEdit()
    if (bound && getYdoc() && getYnodes()) syncLocalEdit(pending)
  }

  const unbinds = [
    editor.onEditorEvent('node:updated', (id, changes) =>
      recordLayer(id, (pending, loading) => {
        // A direct parentId write, as a checkpoint restore makes, syncs as a move when it
        // differs from the shared tree; a childIds write re-keys the children out of order.
        pending.changed.add(id)
        if ('childIds' in changes) pending.reordered.add(id)
        if (!loading && changes.derivedTextGlyphs?.length) pending.reshaped.add(id)
        if (!loading) addEditedFields(pending, id, Object.keys(changes))
      })
    ),
    editor.onEditorEvent('node:created', (node) =>
      recordLayer(node.id, (pending) => {
        pending.changed.add(node.id)
        pending.placed.add(node.id)
      })
    ),
    editor.onEditorEvent('node:reparented', (nodeId, oldParentId) =>
      recordLayer(nodeId, (pending, loading) => {
        pending.changed.add(nodeId)
        pending.placed.add(nodeId)
        // A reparented layer keeps its place on the canvas by new coordinates.
        if (!loading) addEditedFields(pending, nodeId, TRANSFORM_FIELDS)
        if (oldParentId) pending.previousParents.add(oldParentId)
      })
    ),
    editor.onEditorEvent('node:reordered', (nodeId, _parentId, _index, previousParentId) =>
      recordLayer(nodeId, (pending) => {
        pending.placed.add(nodeId)
        if (previousParentId) pending.previousParents.add(previousParentId)
      })
    ),
    editor.onEditorEvent('node:deleted', (id) => {
      // A load that is undone takes back its own layers, not the room's.
      if (!isLoading()) record((pending) => pending.deleted.add(id))
    })
  ]
  return () => {
    // An edit made just before leaving still reaches the room.
    if (!isLocalEditEmpty(edit)) flush()
    bound = false
    for (const unbind of unbinds) unbind()
  }
}

export function registerYjsObservers({
  editor,
  ynodes,
  yimages,
  hasImageRef,
  getSuppressYjsEvents,
  setSuppressGraphSync,
  applyYjsToGraph
}: YjsObserverOptions): () => void {
  function onNodes(events: Y.YEvent<Y.Map<unknown>>[]) {
    if (getSuppressYjsEvents()) return
    setSuppressGraphSync(true)
    try {
      // A collaborator's change is never an edit in progress here, such as an agent's.
      editor.graph.runOutsideEdits(() => applyYjsToGraph(events))
      editor.requestRender()
    } catch (error) {
      logCollabSyncError('Failed to apply remote graph changes', error)
    } finally {
      setSuppressGraphSync(false)
    }
  }

  function onImages(event: Y.YMapEvent<Uint8Array>) {
    if (getSuppressYjsEvents()) return
    try {
      for (const [key, change] of event.changes.keys) {
        if (change.action === 'add' || change.action === 'update') {
          const data = yimages.get(key)
          if (data) editor.graph.images.set(key, new Uint8Array(data))
        } else if (!hasImageRef?.(key)) {
          editor.graph.images.delete(key)
        }
      }
      editor.requestRender()
    } catch (error) {
      logCollabSyncError('Failed to apply remote image changes', error)
    }
  }

  ynodes.observeDeep(onNodes)
  yimages.observe(onImages)
  return () => {
    ynodes.unobserveDeep(onNodes)
    yimages.unobserve(onImages)
  }
}

/** Whether a layer is an instance or sits in one, whose layers follow a component. */
function isInstanceLayer(graph: SceneGraph, id: string): boolean {
  return graph.closest(id, (node) => node.type === 'INSTANCE') !== undefined
}

export function createYjsGraphSync({
  getEditor,
  getYdoc,
  getYnodes,
  getYimages,
  shareImage,
  setSuppressYjsEvents,
  onApplied,
  fromStoredFile = false
}: YjsGraphSyncOptions) {
  let shared: SharedTree | null = null
  /** The text shapes this peer has put in the room from the document's file. */
  let fileShapeBytes = 0
  /** Edits made before this peer knew the room's root, which the room did not take. */
  let heldBack = createLocalEdit()

  function sharedTreeOf(ydoc: Y.Doc): SharedTree {
    if (shared?.ydoc !== ydoc) {
      shared = createSharedTree(
        ydoc,
        () => getEditor().graph,
        () => {
          const ynodes = getYnodes()
          return ynodes && nodeTreeRecords(ynodes)
        }
      )
    }
    return shared
  }

  /** Whether the text shapes of layers new to the room, from the document's file, stay there. */
  function keepShapesInFile(graph: SceneGraph, layerIds: Iterable<string>): boolean {
    if (!fromStoredFile) return false
    for (const id of layerIds) {
      const node = graph.getNode(id)
      if (node) fileShapeBytes += textShapeBytes(node)
    }
    return fileShapeBytes > MAX_FILE_SHAPE_BYTES
  }

  function writeNode(
    graph: SceneGraph,
    ynodes: YNodes,
    nodeId: string,
    shapesInFile: boolean,
    reshaped = false
  ): void {
    const node = graph.getNode(nodeId)
    if (!node) return
    let ynode = ynodes.get(nodeId)
    if (!ynode) {
      ynode = new Y.Map()
      ynodes.set(nodeId, ynode)
    }
    const omitted = nodeId === graph.rootId ? DOCUMENT_NODE_FIELDS : []
    syncEncodedNodeToYMap(node, ynode, { omitted, shapesInFile, reshaped })

    const localYimages = getYimages()
    if (!localYimages) return
    for (const imageHash of layerImageHashes(node)) {
      if (localYimages.has(imageHash)) {
        continue
      }
      const data = graph.images.get(imageHash)
      if (data && !shareImage?.(imageHash, data)) {
        localYimages.set(imageHash, data)
      }
    }
  }

  /**
   * Removes the layers an older file brought back after they were deleted in the room. One that
   * holds a layer the room has stays, and is only this tab's.
   */
  function dropDeletedLayers(graph: SceneGraph, deleted: ReadonlySet<string>) {
    const holdsOthers = (id: string): boolean =>
      (graph.getNode(id)?.childIds ?? []).some((child) => !deleted.has(child) || holdsOthers(child))
    const gone = [...deleted].filter((id) => graph.getNode(id) && !holdsOthers(id))
    if (gone.length === 0) return
    // What the tab loads and unloads is no edit of its own.
    graph.applyImportedStateDuring(() => {
      for (const id of gone) graph.deleteNode(id)
    })
    onApplied?.()
  }

  /** Writes one local edit: changed layers' fields, deletions, and where layers now sit. */
  function syncLocalEdit(edit: LocalEdit) {
    const graph = getEditor().graph
    const ydoc = getYdoc()
    const ynodes = getYnodes()
    if (!ydoc || !ynodes) return
    const tree = sharedTreeOf(ydoc)
    const loaded = new Set(edit.loaded)
    const deleted = new Set([...loaded].filter((id) => wasDeletedFromRoom(ynodes, id)))
    const isMissing = (id: string) => tree.rootId !== null && !ynodes.has(id) && !deleted.has(id)
    dropLoadedLayers(edit, isMissing)
    dropDeletedLayers(graph, deleted)
    const arriving = [...edit.changed].filter((id) => loaded.has(id))
    const keepArriving = arriving.length > 0 && keepShapesInFile(graph, arriving)
    // Shapes the room does not hold were left in the file, until an edit makes others.
    const shapesInFile = (id: string) =>
      !edit.reshaped.has(id) && (ynodes.has(id) || (keepArriving && loaded.has(id)))
    const write = (id: string) =>
      writeNode(graph, ynodes, id, shapesInFile(id), edit.reshaped.has(id))
    if (tree.rootId === null) mergeLocalEdit(heldBack, edit)
    setSuppressYjsEvents(true)
    try {
      ydoc.transact(() => {
        for (const id of edit.deleted) {
          if (graph.getNode(id)) {
            // Deleted and restored within the edit, as an undo can.
            edit.changed.add(id)
            edit.placed.add(id)
            continue
          }
          ynodes.delete(id)
          tree.tree.deleteLayer(id)
        }
        keepSharedLayers(tree, graph, edit)
        for (const id of edit.changed) write(id)
        for (const id of edit.placed) if (!ynodes.has(id)) write(id)
        writeLocalPlacement(tree, graph, nodeTreeRecords(ynodes), ydoc.getMap('meta'), edit)
      })
    } catch (error) {
      logCollabSyncError('Failed to sync local edit', error)
    } finally {
      setSuppressYjsEvents(false)
    }
  }

  function syncNodeToYjs(nodeId: string) {
    const edit = createLocalEdit()
    edit.changed.add(nodeId)
    syncLocalEdit(edit)
  }

  /**
   * Shares this peer's whole document, as Share does: every layer, its parent with counter 0, its
   * order, and its page, with its root as the room's.
   */
  function syncAllNodesToYjs() {
    const graph = getEditor().graph
    const ydoc = getYdoc()
    const ynodes = getYnodes()
    if (!ydoc || !ynodes) return
    setSuppressYjsEvents(true)
    try {
      ydoc.transact(() => {
        const ids = Array.from(graph.getAllNodes(), (node) => node.id)
        const shapesInFile = keepShapesInFile(graph, ids)
        for (const id of ids) {
          // Shapes made since the file was read are not in the file others opened.
          const reshaped =
            graph.getNode(id)?.source.editedFields.includes('derivedTextGlyphs') ?? false
          writeNode(graph, ynodes, id, shapesInFile && !reshaped, reshaped)
        }
        for (const node of graph.getAllNodes()) {
          const ynode = ynodes.get(node.id)
          if (!ynode) continue
          if (node.parentId === null) writeRootEntries(ynode)
          const pageId = pageOf(graph, node.id)
          if (pageId !== undefined) writePage(ynode, pageId)
          const children = node.childIds.filter((id) => graph.getNode(id)?.parentId === node.id)
          const keys = siblingOrderKeys(children.map(() => undefined))
          children.forEach((childId, index) => {
            const child = ynodes.get(childId)
            if (!child) return
            writeParentEntry(child, node.id, 0)
            writeOrderKey(child, keys[index])
          })
        }
        claimRoot(ydoc.getMap('meta'), graph.rootId)
        markTreeFormat(ydoc.getMap('meta'))
      })
      heldBack = createLocalEdit()
      recordLocalLayers(
        sharedTreeOf(ydoc),
        nodeTreeRecords(ynodes),
        ydoc.getMap('meta'),
        ynodes.keys()
      )
    } catch (error) {
      logCollabSyncError('Failed to sync document', error)
    } finally {
      setSuppressYjsEvents(false)
    }
  }

  function applyYjsToGraph(events: Y.YEvent<Y.Map<unknown>>[]) {
    const editor = getEditor()
    const ydoc = getYdoc()
    const ynodes = getYnodes()
    if (!ydoc || !ynodes) return
    const changed = new Set<string>()
    const deleted = new Set<string>()
    for (const event of events) {
      if (event.target === ynodes) {
        for (const [key, change] of event.changes.keys) {
          if (change.action === 'delete') deleted.add(key)
          else changed.add(key)
        }
        continue
      }
      // The path from the nodes map starts with the layer's id, whether its own field changed
      // or an entry of its nested parents map did.
      const [nodeId] = event.path
      if (typeof nodeId === 'string') changed.add(nodeId)
    }

    const roomRoot = readRoot(ydoc.getMap('meta'))
    for (const nodeId of changed) {
      const ynode = ynodes.get(nodeId)
      if (ynode) applyYnodeToGraph(editor.graph, nodeId, ynode, roomRoot)
    }
    const gone = [...deleted].filter((nodeId) => !ynodes.has(nodeId))
    // Moves go first, so a layer moved out of a deleted parent survives the deletion.
    applySharedTree(
      sharedTreeOf(ydoc),
      editor.graph,
      nodeTreeRecords(ynodes),
      ydoc.getMap('meta'),
      changed,
      gone
    )
    for (const nodeId of gone) editor.graph.deleteNode(nodeId)
    onApplied?.()
  }

  /** Applies a layer's own fields; `applySharedTree` places it in the tree afterwards. */
  function applyYnodeToGraph(
    graph: SceneGraph,
    nodeId: string,
    ynode: Y.Map<unknown>,
    roomRoot: string | undefined
  ) {
    const decoded = decodeNodeFromYjs(ynode)
    // The document node's plugin data arrives entry by entry (`document/sync.ts`).
    const props: ReturnType<typeof decodeNodeFromYjs> =
      nodeId === roomRoot || nodeId === graph.rootId ? omit(decoded, DOCUMENT_NODE_FIELDS) : decoded
    const node = graph.getNode(nodeId)
    if (node) {
      // Only what differs: joining a room replays every layer, and a layer that already reads the
      // same is no change, so it neither marks the document unsaved nor costs a redraw. The text
      // picture is a cache the decoder clears, so it goes along only with a real change.
      const { textPicture, ...fields } = props
      if (fields.source) fields.source = withFileTextShapes(fields.source, ynode, node)
      const changes = pickBy(fields, (value, key) => !isEqual(Reflect.get(node, key), value))
      if (!isEmptyObject(changes)) graph.updateNode(nodeId, { ...changes, textPicture })
      return
    }
    const type = props.type
    if (type) graph.createNodeWithId(nodeId, type, null, { ...props, childIds: [] })
  }

  /** Whether the room has a root, which this peer's edits then go under. */
  function takeRoomRoot(): boolean {
    const ydoc = getYdoc()
    const rootId = ydoc ? readRoot(ydoc.getMap('meta')) : undefined
    if (!ydoc || rootId === undefined) return false
    const tree = sharedTreeOf(ydoc)
    if (tree.rootId === null) tree.setRoot(rootId)
    return true
  }

  /**
   * Writes the edits made before the room's root was known, once this peer's document follows
   * that root, as a stored document's tab does: what was drawn while the room loaded joins it.
   */
  function syncHeldBackEdits() {
    if (isLocalEditEmpty(heldBack) || !takeRoomRoot()) return
    const edit = heldBack
    heldBack = createLocalEdit()
    syncLocalEdit(edit)
  }

  /**
   * Settles the layers under the document's root that the room does not hold, once this peer's
   * document gives way to the room's copy. A layer keeps its ID in the stored file, so one the
   * room never held is of a page nobody there had read yet: it stays, and joins the room. One
   * deleted in the room goes, and so does what sits in an instance the room holds: each time a
   * file opens, those layers are numbered afresh, and the room's own would sit beside them.
   */
  function dropLayersOutsideRoom() {
    const graph = getEditor().graph
    const ynodes = getYnodes()
    if (!ynodes) return
    const dropped: string[] = []
    const unread = createLocalEdit()
    const take = (id: string) => {
      if (wasDeletedFromRoom(ynodes, id)) {
        dropped.push(id)
        return
      }
      for (const ids of [unread.changed, unread.placed, unread.loaded]) ids.add(id)
      for (const childId of graph.getNode(id)?.childIds ?? []) visitChild(id, childId)
    }
    const visitChild = (parentId: string, childId: string) => {
      if (ynodes.has(childId)) visit(childId)
      else if (ynodes.has(parentId) && isInstanceLayer(graph, parentId)) dropped.push(childId)
      else take(childId)
    }
    const visit = (id: string) => {
      for (const childId of graph.getNode(id)?.childIds ?? []) visitChild(id, childId)
    }
    visit(graph.rootId)
    for (const id of dropped) graph.deleteNode(id)
    // The page the tab was on may have been the file's own; it moves to one of the room's.
    if (dropped.length > 0) onApplied?.()
    if (unread.loaded.size === 0 || getEditor().isReadOnly()) return
    takeRoomRoot()
    syncLocalEdit(unread)
  }

  return {
    syncNodeToYjs,
    syncLocalEdit,
    syncAllNodesToYjs,
    applyYjsToGraph,
    syncHeldBackEdits,
    dropLayersOutsideRoom
  }
}
