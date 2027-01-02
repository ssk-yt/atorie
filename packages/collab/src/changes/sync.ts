import { isEqual, omit, omitBy, partition, pickBy, union } from 'es-toolkit'
import type * as Y from 'yjs'

import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { isGeneratedFrame } from '@open-pencil/scene-graph/generated'
import { hasSpelledId } from '@open-pencil/scene-graph/instances'
import { cloneInstanceOverrideState } from '@open-pencil/scene-graph/instances/overrides'
import { siblingOrderKeys } from '@open-pencil/scene-graph/order-keys'
import { layerImageHashes } from '@open-pencil/scene-graph/transfer'
import { appendAll } from '@open-pencil/std/arrays'

import type { CollabEditor } from '../editor'
import {
  decodeNodeFields,
  decodeNodeFromYjs,
  DOCUMENT_NODE_FIELDS,
  encodeNodeFields,
  encodeNodeForYjs,
  normalizeSourceMetadata
} from '../node-codec'
import { ROOM_FIELD_DEFAULTS } from '../room-defaults'
import { ROOM_UPKEEP } from '../saves'
import { claimRoot, markTreeFormat, readRoot, type YMeta } from '../shared-tree/fields'
import {
  addEditedFields,
  applySharedTree,
  createLocalEdit,
  createSharedTree,
  isLocalEditEmpty,
  keepSharedLayers,
  mergeLocalEdit,
  placeSharedLayers,
  writeLocalPlacement,
  type LocalEdit
} from '../shared-tree/sync'
import { roomRevisions } from './revisions'
import { changeTreeRecords, openChangeRoom, setsWhole, type ChangedLayers } from './room'

export type ChangeSyncOptions = {
  editor: CollabEditor
  ydoc: Y.Doc
  meta: YMeta
  /** Shares an image a layer uses; what the room does with its bytes is the caller's. */
  shareImage?: (name: string, bytes: Uint8Array) => void
  setSuppressYjsEvents: (value: boolean) => void
  /** Called after the room's layers reach the graph, which may have removed some. */
  onApplied?: () => void
  /**
   * The room dropped edits this peer never received, as it does once they are in the stored file,
   * or someone outside the room stored that file: only opening it again brings what it holds.
   */
  onBehind?: () => void
}

/** What a layer records of its place, which the tree shares, and of its own drawing. */
const NOT_FIELDS = new Set(['parentId', 'childIds', 'textPicture'])

/** A layer whose sublayers a file numbers by what they copy, whatever their ids are here. */
const holdsCopies = (node: SceneNode) => node.type === 'INSTANCE' || isGeneratedFrame(node)

/**
 * Keeps a document in step with a room that holds only what changed since its stored file
 * (`openChangeRoom`). Every peer must have the whole file in its graph before it follows: what
 * the room leaves out is there.
 */
export function createChangeSync({
  editor,
  ydoc,
  meta,
  shareImage,
  setSuppressYjsEvents,
  onApplied,
  onBehind
}: ChangeSyncOptions) {
  const room = openChangeRoom(ydoc)
  const revisions = roomRevisions(meta)
  const shared = createSharedTree(
    ydoc,
    () => editor.graph,
    () => records
  )
  const { tree } = shared
  const records = changeTreeRecords(room, () => tree)
  /** Edits made before this peer followed the room, which then go into it. */
  let heldBack = createLocalEdit()
  let follows = false
  /** Layers the room changed that this peer's graph does not have, as far as it loaded the file. */
  const missing = new Set<string>()

  function report(context: string, error: unknown) {
    console.error(`[Collab] ${context}:`, error)
  }

  /** Layers as they were before an edit changed them, and whether the room is changing them now. */
  const before = new Map<string, SceneNode>()
  let applying = false

  /**
   * Keeps each layer as it was before this peer's edit. An edit's events name what it meant to
   * set, but not all it did: a fill takes its variable along, and an instance records its layers'
   * overrides. `SceneGraph.willChangeNode`, which undo rests on too, comes before any of it.
   */
  const stopRecording = editor.graph.observeNodeChanges({
    before(node) {
      const { graph } = editor
      if (applying || before.has(node.id) || editor.isReadOnly()) return
      if (graph.isApplyingImportedState || graph.isApplyingDerivedLayout) return
      // After the flush of the edit's events, for a change that came with none.
      if (before.size === 0) queueMicrotask(() => queueMicrotask(flushRecorded))
      const instanceOverrides =
        node.type === 'INSTANCE'
          ? cloneInstanceOverrideState(node.instanceOverrides)
          : node.instanceOverrides
      before.set(node.id, { ...node, instanceOverrides })
    },
    created: () => undefined
  })

  function flushRecorded() {
    if (before.size > 0) syncLocalEdit(createLocalEdit())
  }

  /** Adds the fields that differ from before the edit to those its events named. */
  function takeRecorded(graph: SceneGraph, edit: LocalEdit) {
    for (const [id, was] of before) {
      const node = graph.getNode(id)
      if (!node) continue
      const changed = Object.keys({ ...was, ...node }).filter(
        (key) => !NOT_FIELDS.has(key) && !isEqual(Reflect.get(was, key), Reflect.get(node, key))
      )
      if (changed.length === 0) continue
      edit.changed.add(id)
      addEditedFields(edit, id, changed)
    }
    before.clear()
  }

  const ownFields = (graph: SceneGraph, id: string) =>
    id === graph.rootId ? DOCUMENT_NODE_FIELDS : []

  // ── What this peer sends ──────────────────────────────────────────────────────────────────

  /** A layer's fields as another peer could make it from: all but those at the room's defaults. */
  function wholeLayer(graph: SceneGraph, node: SceneNode): Record<string, unknown> {
    const fields = omit(encodeNodeForYjs(node), ['id', ...ownFields(graph, node.id)])
    return omitBy(
      fields,
      (value, key) => key in ROOM_FIELD_DEFAULTS && isEqual(value, ROOM_FIELD_DEFAULTS[key])
    )
  }

  function shareImages(graph: SceneGraph, node: SceneNode) {
    for (const hash of layerImageHashes(node)) {
      const bytes = graph.images.get(hash)
      if (bytes) shareImage?.(hash, bytes)
    }
  }

  /** Writes a layer the room has to hold all of, as nobody else may have it. */
  function writeNew(graph: SceneGraph, node: SceneNode) {
    // What was set in an earlier life of the layer, as before its deletion, is in its fields now.
    room.clearFields(node.id)
    room.setBulk(node.id, wholeLayer(graph, node))
    room.setState(node.id, 'new')
    shareImages(graph, node)
  }

  /** Writes the fields an edit set on a layer everyone has. */
  function writeFields(graph: SceneGraph, node: SceneNode, names: ReadonlySet<string>) {
    const fields = omit(encodeNodeFields(node, names), ['id', ...ownFields(graph, node.id)])
    for (const [name, value] of Object.entries(fields)) {
      const held = room.fields(node.id, [name]).at(0)
      if (!held || !isEqual(held[1], value)) room.setField(node.id, name, value)
    }
    for (const name of node.source.editedFields) {
      if (names.has(name)) room.markEdited(node.id, name)
    }
    shareImages(graph, node)
  }

  /**
   * Has the room hold every layer under `topId`. A stored file numbers an instance's layers by
   * what they copy, so one made while the room is live has another id in the next file than it has
   * here; whoever opens that file takes the room's layers in place of the file's.
   */
  function claim(graph: SceneGraph, topId: string) {
    const pending = [topId]
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      const node = graph.getNode(id)
      if (!node) continue
      appendAll(pending, node.childIds)
      if (id === topId || room.hasBulk(id)) continue
      room.setBulk(id, wholeLayer(graph, node))
      for (const [parentId, counter] of tree.entriesOf(id) ?? []) {
        room.setParent(id, parentId, counter)
      }
      const orderKey = tree.orderKeyOf(id)
      if (orderKey && !room.orderKeyOf(id)) room.setOrderKey(id, orderKey)
      shareImages(graph, node)
    }
    room.setWhole(topId)
  }

  /** The outermost layer from `id` up that `accepts` does, itself included. */
  function outermost(
    graph: SceneGraph,
    id: string,
    accepts: (node: SceneNode) => boolean
  ): string | undefined {
    let found: string | undefined
    for (
      let node = graph.getNode(id);
      node;
      node = node.parentId ? graph.getNode(node.parentId) : undefined
    ) {
      if (accepts(node)) found = node.id
    }
    return found
  }

  /**
   * Whether a file will number some layer under `topId` otherwise than it is here. A copy made live
   * has the id its place spells, which every file gives it, unless it was pasted or its component
   * holds layers a file numbers anew.
   */
  function numberedOtherwise(graph: SceneGraph, topId: string): boolean {
    return layersUnder(graph, topId).some((id) => {
      const node = id === topId ? undefined : graph.getNode(id)
      return node !== undefined && !hasSpelledId(graph, node)
    })
  }

  /** The layers whose every sublayer the room has to hold after an edit. */
  function claimedBy(graph: SceneGraph, edit: LocalEdit, made: ReadonlySet<string>): Set<string> {
    const tops = new Set<string>()
    const add = (id: string | undefined) => {
      if (id !== undefined) tops.add(id)
    }
    const copies = new Set<string>()
    for (const id of made) {
      const top = outermost(graph, id, holdsCopies)
      if (top !== undefined) copies.add(top)
    }
    for (const top of copies) if (numberedOtherwise(graph, top)) tops.add(top)
    for (const id of edit.placed) add(outermost(graph, id, (node) => room.isWhole(node.id)))
    for (const [id, names] of edit.fields) {
      // A whole instance that becomes a frame holds instances that can leave it on their own.
      if (!names.has('type') || !room.isWhole(id)) continue
      for (const inner of layersUnder(graph, id)) {
        const node = graph.getNode(inner)
        if (node && holdsCopies(node)) tops.add(inner)
      }
    }
    return tops
  }

  /** Takes the layers only loading touched out of an edit, and learns where they sit. */
  function takeLoaded(graph: SceneGraph, edit: LocalEdit) {
    const arrived: string[] = []
    for (const id of edit.loaded) {
      for (const ids of [edit.changed, edit.placed, edit.reordered, edit.reshaped]) ids.delete(id)
      if (graph.getNode(id) && (!tree.has(id) || missing.has(id))) arrived.push(id)
    }
    edit.loaded.clear()
    if (arrived.length === 0) return
    seed(graph, arrived)
    tree.resolve()
    const touched = arrived.filter((id) => missing.delete(id) || room.holds(id))
    if (!follows || touched.length === 0) return
    layWhole(graph, touched)
  }

  /** Writes one local edit: the fields it set, the layers it made or removed, and where they sit. */
  function syncLocalEdit(edit: LocalEdit) {
    const { graph } = editor
    setSuppressYjsEvents(true)
    try {
      takeLoaded(graph, edit)
      takeRecorded(graph, edit)
      if (!follows) mergeLocalEdit(heldBack, edit)
      else if (!isLocalEditEmpty(edit)) ydoc.transact(() => writeEdit(graph, edit))
    } catch (error) {
      report('Failed to sync local edit', error)
    } finally {
      setSuppressYjsEvents(false)
    }
  }

  function writeEdit(graph: SceneGraph, edit: LocalEdit) {
    for (const id of edit.deleted) {
      if (graph.getNode(id)) {
        // Deleted and restored within the edit, as an undo can: it is made anew below.
        tree.deleteLayer(id)
        edit.changed.add(id)
        edit.placed.add(id)
        continue
      }
      if (!tree.has(id) && !room.holds(id)) continue
      const parentId = tree.parentOf(id)
      if (parentId && graph.getNode(parentId)) edit.previousParents.add(parentId)
      room.setState(id, 'gone')
      tree.deleteLayer(id)
    }
    keepSharedLayers(shared, graph, edit)
    const made = new Set<string>()
    for (const id of [...edit.changed, ...edit.placed]) {
      const node = graph.getNode(id)
      if (!node || made.has(id)) continue
      if (!tree.has(id)) {
        writeNew(graph, node)
        edit.placed.add(id)
        made.add(id)
      } else {
        writeFields(graph, node, edit.fields.get(id) ?? new Set())
      }
    }
    writeLocalPlacement(shared, graph, records, meta, edit)
    for (const topId of claimedBy(graph, edit, made)) claim(graph, topId)
  }

  // ── What this peer takes ──────────────────────────────────────────────────────────────────

  /** All of a layer the room holds all of. */
  function completeLayer(id: string): Partial<SceneNode> {
    const fields = new Map([...room.bulk(id), ...room.fields(id, room.fieldNames(id))])
    return decodeNodeFromYjs(fields)
  }

  function withEditedFields(source: SceneNode['source'], id: string): SceneNode['source'] {
    const edited = room.editedFields(id)
    if (edited.every((name) => source.editedFields.includes(name))) return source
    return { ...source, editedFields: union(source.editedFields, edited) }
  }

  /** Applies the fields `names` of a layer, or all the room has with null. */
  function applyFields(graph: SceneGraph, id: string, names: ReadonlySet<string> | null) {
    const node = graph.getNode(id)
    // A copied layer that is here came from the file the copies did.
    const whole = node ? names === null && room.stateOf(id) === 'new' : room.hasBulk(id)
    if (!node && !whole) {
      missing.add(id)
      return
    }
    const fields = room.fields(id, names ?? room.fieldNames(id))
    const props = omit(whole ? completeLayer(id) : decodeNodeFields(fields), [
      ...ownFields(graph, id),
      'textPicture'
    ]) as Partial<SceneNode>
    if (!node) {
      if (!props.type) return
      const source = withEditedFields(props.source ?? normalizeSourceMetadata(undefined), id)
      graph.createNodeWithId(id, props.type, null, { ...props, source, childIds: [] })
      return
    }
    const source = fields.some(([name]) => name === 'source')
      ? normalizeSourceMetadata(props.source)
      : node.source
    props.source = withEditedFields(source, id)
    const changes = pickBy(props, (value, key) => !isEqual(Reflect.get(node, key), value))
    const changed = Object.keys(changes) as (keyof SceneNode)[]
    if (changed.length === 0) return
    const absent = changed.filter((name) => changes[name] === undefined)
    graph.restoreNodeProperties(id, { ...omit(changes, absent), textPicture: null }, absent)
  }

  /** Brings the graph to what the room now says of `touched`, a layer's every field with null. */
  function applyLayers(touched: ReadonlyMap<string, ReadonlySet<string> | null>) {
    whileApplying(() => layChanges(touched))
  }

  function whileApplying(apply: () => void) {
    const was = applying
    applying = true
    try {
      apply()
    } finally {
      applying = was
    }
  }

  function layChanges(touched: ReadonlyMap<string, ReadonlySet<string> | null>) {
    const { graph } = editor
    const gone = [...touched.keys()].filter((id) => room.stateOf(id) === 'gone')
    // The fields say what the sender's save would write, so taking them marks nothing edited.
    graph.preserveSourceMetadataDuring(() => {
      for (const [id, names] of touched) {
        if (room.stateOf(id) !== 'gone') applyFields(graph, id, names)
      }
    })
    // Moves go first, so a layer moved out of a deleted parent survives the deletion.
    applySharedTree(shared, graph, records, meta, touched.keys(), gone)
    for (const id of gone) {
      missing.delete(id)
      graph.deleteNode(id)
    }
  }

  /**
   * Lays all the room has of `ids` over layers just read from the file. The tree has the room's
   * places already, so layers go to them before those the room deleted go: a layer moved out of a
   * deleted one is still in it in the file.
   */
  function layWhole(graph: SceneGraph, ids: readonly string[]) {
    const [gone, kept] = partition(ids, (id) => room.stateOf(id) === 'gone')
    applyLayers(new Map(kept.map((id) => [id, null])))
    whileApplying(() =>
      placeSharedLayers(
        shared,
        graph,
        kept.filter((id) => tree.has(id))
      )
    )
    applyLayers(new Map(gone.map((id) => [id, null])))
  }

  /** Applies what one transaction of another peer changed in the room. */
  function applyChanges(touched: ChangedLayers) {
    if (!follows || touched.size === 0) return
    applyLayers(
      // A layer made again, as by undoing its deletion, comes back whole.
      new Map(
        [...touched].map(([id, names]) => [
          id,
          editor.graph.getNode(id) && !setsWhole(names) ? names : null
        ])
      )
    )
    onApplied?.()
  }

  // ── Following the room ────────────────────────────────────────────────────────────────────

  /** Records where `layerIds` sit in this peer's graph, as the file everyone opened has them. */
  function seed(graph: SceneGraph, layerIds: Iterable<string>) {
    const parents = new Set<string>()
    for (const id of layerIds) {
      const parentId = graph.getNode(id)?.parentId
      if (id === graph.rootId) tree.setLayer(id, new Map(), undefined)
      else if (parentId) parents.add(parentId)
    }
    for (const parentId of parents) {
      const children = graph.getNode(parentId)?.childIds ?? []
      // The same for everyone who opened the file, so no random suffix.
      const keys = siblingOrderKeys(children.map((id) => tree.orderKeyOf(id)))
      children.forEach((id, index) => {
        if (!tree.has(id)) tree.setLayer(id, new Map([[parentId, 0]]), keys[index])
      })
    }
  }

  /** Every layer under the graph's root. */
  function layersUnder(graph: SceneGraph, rootId: string): string[] {
    const found: string[] = []
    const pending = [rootId]
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      found.push(id)
      for (const childId of graph.getNode(id)?.childIds ?? []) pending.push(childId)
    }
    return found
  }

  /** Removes the file's numbering of layers the room holds under ids of its own. */
  function dropRenumberedCopies(graph: SceneGraph) {
    const strays = room
      .wholeLayers()
      .flatMap((topId) => layersUnder(graph, topId).filter((id) => id !== topId && !room.holds(id)))
    for (const id of strays) {
      tree.deleteLayer(id)
      graph.deleteNode(id)
    }
  }

  /**
   * Lays the room's changes over this peer's document once the room says it is this one, and sends
   * what was drawn here while the room loaded. Returns whether the peer follows the room.
   */
  function follow(): boolean {
    const { graph } = editor
    const rootId = readRoot(meta)
    if (follows || rootId === undefined || graph.rootId !== rootId) return follows
    shared.setRoot(rootId)
    room.reindex()
    for (const id of room.layers()) {
      if (room.stateOf(id) === 'gone') {
        tree.deleteLayer(id)
        continue
      }
      const entries = records.entriesOf(id)
      if (entries) tree.setLayer(id, entries, records.orderKeyOf(id))
    }
    tree.resolve()
    follows = true
    const edit = heldBack
    heldBack = createLocalEdit()
    if (!editor.isReadOnly()) syncLocalEdit(edit)
    layWhole(graph, room.layers())
    whileApplying(() => dropRenumberedCopies(graph))
    onApplied?.()
    return true
  }

  /** Starts an empty room from this peer's document, which is its stored file's `revision`. */
  function share(revision: string) {
    setSuppressYjsEvents(true)
    try {
      ydoc.transact(() => {
        revisions.setRevision(revision)
        claimRoot(meta, editor.graph.rootId)
        markTreeFormat(meta)
      })
    } finally {
      setSuppressYjsEvents(false)
    }
    follow()
  }

  /**
   * Notes that the stored file holds all the room had at `state`, as `revision`, and takes that out
   * of the room, so it does not grow for as long as people edit. What the file numbers otherwise
   * stays, and so does where layers were put.
   */
  function stored(state: Uint8Array, revision: string) {
    if (!follows || missing.size > 0) return
    const { graph } = editor
    ydoc.transact(() => {
      room.trim(
        state,
        // What was detached is made of layers like any other, which keep their ids in a file.
        (id) => !outermost(graph, id, (node) => holdsCopies(node) && room.isWhole(node.id))
      )
      revisions.setTrimmed(state)
      revisions.setRevision(revision)
    }, ROOM_UPKEEP)
  }

  const onMeta = (event: Y.YMapEvent<unknown>, transaction: Y.Transaction) => {
    if (follows && revisions.leavesBehind(event, transaction)) onBehind?.()
  }
  meta.observe(onMeta)
  // Before anyone edits here, so what is drawn while the room loads shows as an edit of the file.
  seed(editor.graph, layersUnder(editor.graph, editor.graph.rootId))
  tree.resolve()

  /**
   * Follows the room's changes: `take` runs each batch, for the caller to hold back its own sync
   * while it does. Returns the unsubscribe.
   */
  function observe(take: (apply: () => void) => void): () => void {
    const onChanges = (event: Y.YMapEvent<unknown>, transaction: Y.Transaction) => {
      // This peer's own writes are indexed as they are made.
      if (transaction.local) return
      const touched = room.follow(event)
      take(() => {
        try {
          // A collaborator's change is never an edit in progress here, such as an agent's.
          editor.graph.runOutsideEdits(() => applyChanges(touched))
          editor.requestRender()
        } catch (error) {
          report('Failed to apply remote graph changes', error)
        }
      })
    }
    room.changes.observe(onChanges)
    return () => room.changes.unobserve(onChanges)
  }

  return {
    room,
    syncLocalEdit,
    observe,
    follow,
    share,
    stored,
    revision: () => revisions.revision(),
    trimmed: () => revisions.trimmed(),
    /** Has everyone open the stored file again, as `revision` holds edits the room never had. */
    openAgain: (revision: string) => {
      ydoc.transact(() => revisions.setOutside(revision), ROOM_UPKEEP)
    },
    /** How many entries the room holds, which a save takes out of it. */
    size: () => room.entryCount,
    /** Layers the room changed that this peer's document lacks, so a save of it would lose them. */
    missing: (): ReadonlySet<string> => missing,
    dispose() {
      stopRecording()
      meta.unobserve(onMeta)
    }
  }
}

export type ChangeSync = ReturnType<typeof createChangeSync>
