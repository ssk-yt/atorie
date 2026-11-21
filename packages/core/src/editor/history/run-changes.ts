import { isEqual, pick, uniq } from 'es-toolkit'

import type { SceneGraph, SceneNode, Variable, VariableCollection } from '@open-pencil/scene-graph'

import { storeLayer, type DocumentChange, type StoredLayer } from './document-change'

/**
 * One side of a layer in a run: not there, the whole layer (one the run created or deleted), or
 * only the fields the run changed on a layer it kept. A field the layer lacks holds `undefined`,
 * which structured clone and IndexedDB keep.
 */
export type RunLayerSide =
  | { kind: 'absent' }
  | { kind: 'layer'; layer: StoredLayer }
  | { kind: 'fields'; fields: Partial<SceneNode> }

/** A layer as a run found it and as it left it. */
export interface RunLayerChange {
  before: RunLayerSide
  after: RunLayerSide
}

/** A record as a run found it and as it left it; `null` where it did not exist. */
export interface RunRecordChange<T> {
  before: T | null
  after: T | null
}

/**
 * What a run of agent edits changed, as one change from the document it found to the one it left
 * (04 §1.4 `RunChanges`): each layer's fields as they were before it first touched them and after
 * its last edit, the child lists it reordered, and the variables it changed. It is what taking the
 * run back compares the document with (`revertRunChanges`). Plain data, kept by structured clone.
 */
export interface RunChanges {
  layers: Record<string, RunLayerChange>
  /** Parents whose children the run added, removed, or reordered, by parent. */
  children: Record<string, { before: string[]; after: string[] }>
  variables: Record<string, RunRecordChange<Variable>>
  collections: Record<string, RunRecordChange<VariableCollection>>
  /** Pages the run changed layers on, laid out again when it is taken back. */
  pageIds: string[]
  /** How many undo steps it took. */
  stepCount: number
}

/** An entry of a record by id, or undefined when it has none. */
function entryOf<T>(record: Record<string, T>, id: string): T | undefined {
  return Object.hasOwn(record, id) ? record[id] : undefined
}

export function emptyRunChanges(): RunChanges {
  return { layers: {}, children: {}, variables: {}, collections: {}, pageIds: [], stepCount: 0 }
}

/** The fields of one side of a field diff, a field the side lacks as `undefined`. */
function sideFields(
  values: Partial<SceneNode>,
  absent: readonly (keyof SceneNode)[]
): Partial<SceneNode> {
  const fields: Partial<SceneNode> = structuredClone(values)
  for (const key of absent) Reflect.set(fields, key, undefined)
  return fields
}

function recordChanges<T>(
  changes: readonly { id: string; before: T | null; after: T | null }[]
): Record<string, RunRecordChange<T>> {
  return Object.fromEntries(
    changes.map(({ id, before, after }) => [id, structuredClone({ before, after })])
  )
}

/** One recorded edit, as a run's change. */
export function runChangesOf(change: DocumentChange): RunChanges {
  const run = emptyRunChanges()
  for (const layer of change.created) {
    run.layers[layer.id] = { before: { kind: 'absent' }, after: { kind: 'layer', layer } }
  }
  for (const layer of change.deleted) {
    run.layers[layer.id] = { before: { kind: 'layer', layer }, after: { kind: 'absent' } }
  }
  for (const update of change.updated) {
    if (!update.fields) continue
    const { before, after, absent } = update.fields
    run.layers[update.id] = {
      before: { kind: 'fields', fields: sideFields(before, absent.before) },
      after: { kind: 'fields', fields: sideFields(after, absent.after) }
    }
  }
  for (const { id, childIds } of change.children.before) {
    run.children[id] = { before: [...childIds], after: [] }
  }
  for (const { id, childIds } of change.children.after) {
    run.children[id] = { before: entryOf(run.children, id)?.before ?? [], after: [...childIds] }
  }
  run.variables = recordChanges(change.variables)
  run.collections = recordChanges(change.collections)
  run.pageIds = [...change.pageIds]
  const empty =
    Object.keys(run.layers).length === 0 &&
    Object.keys(run.children).length === 0 &&
    change.variables.length === 0 &&
    change.collections.length === 0
  run.stepCount = empty ? 0 : 1
  return run
}

/** A whole layer with fields written over it; a field written as `undefined` is removed. */
function withFields(layer: StoredLayer, fields: Partial<SceneNode>): StoredLayer {
  const merged: StoredLayer = { ...layer, ...structuredClone(fields) }
  for (const key of Object.keys(fields)) {
    if (fieldOf(fields as SceneNode, key) === undefined) Reflect.deleteProperty(merged, key)
  }
  return merged
}

/**
 * How a layer was before two edits in a row: as the first found it, with what the second found of
 * fields the first left alone, which were then as they had always been.
 */
function earlierSide(first: RunLayerSide, second: RunLayerSide): RunLayerSide {
  if (first.kind !== 'fields') return first
  if (second.kind === 'layer')
    return { kind: 'layer', layer: withFields(second.layer, first.fields) }
  if (second.kind === 'fields')
    return { kind: 'fields', fields: { ...second.fields, ...first.fields } }
  return first
}

/** How a layer was after two edits in a row: as the second left it, over what the first left. */
function laterSide(first: RunLayerSide, second: RunLayerSide): RunLayerSide {
  if (second.kind !== 'fields') return second
  if (first.kind === 'layer')
    return { kind: 'layer', layer: withFields(first.layer, second.fields) }
  if (first.kind === 'fields')
    return { kind: 'fields', fields: { ...first.fields, ...second.fields } }
  return second
}

function combineRecords<T>(
  first: Record<string, RunRecordChange<T>>,
  second: Record<string, RunRecordChange<T>>
): Record<string, RunRecordChange<T>> {
  const combined = { ...first }
  for (const [id, change] of Object.entries(second)) {
    const earlier = entryOf(first, id)
    combined[id] = earlier ? { before: earlier.before, after: change.after } : change
  }
  return combined
}

/** Two changes in a row as one: what `first` found, and what `second` left. */
export function combineRunChanges(first: RunChanges, second: RunChanges): RunChanges {
  const layers = new Map(Object.entries(first.layers))
  for (const [id, change] of Object.entries(second.layers)) {
    const earlier = layers.get(id)
    if (!earlier) {
      layers.set(id, change)
      continue
    }
    const combined = {
      before: earlierSide(earlier.before, change.before),
      after: laterSide(earlier.after, change.after)
    }
    // Made and removed within the run: nothing to take back.
    if (combined.before.kind === 'absent' && combined.after.kind === 'absent') layers.delete(id)
    else layers.set(id, combined)
  }
  const children = { ...first.children }
  for (const [id, lists] of Object.entries(second.children)) {
    children[id] = {
      before: entryOf(first.children, id)?.before ?? lists.before,
      after: lists.after
    }
  }
  return {
    layers: Object.fromEntries(layers),
    children,
    variables: combineRecords(first.variables, second.variables),
    collections: combineRecords(first.collections, second.collections),
    pageIds: uniq([...first.pageIds, ...second.pageIds]),
    stepCount: first.stepCount + second.stepCount
  }
}

/** A layer's own value of `key`, `undefined` when it lacks it. */
export function fieldOf(node: SceneNode | StoredLayer, key: string): unknown {
  return Object.hasOwn(node, key) ? Reflect.get(node, key) : undefined
}

function settledSide(side: RunLayerSide, live: SceneNode | undefined): RunLayerSide {
  if (side.kind === 'absent' || !live) return { kind: 'absent' }
  if (side.kind === 'layer') return { kind: 'layer', layer: storeLayer(live) }
  const keys = Object.keys(side.fields)
  const fields: Partial<SceneNode> = structuredClone(pick(live, keys as (keyof SceneNode)[]))
  for (const key of keys) if (!Object.hasOwn(live, key)) Reflect.set(fields, key, undefined)
  return { kind: 'fields', fields }
}

/** Fields both sides hold the same value of are left out; a layer with none left is dropped. */
function withoutUnchanged(change: RunLayerChange): RunLayerChange | null {
  const { before, after } = change
  if (before.kind === 'absent' && after.kind === 'absent') return null
  if (before.kind !== 'fields' || after.kind !== 'fields') return change
  const keys = Object.keys(after.fields).filter(
    (key) =>
      !isEqual(fieldOf(before.fields as SceneNode, key), fieldOf(after.fields as SceneNode, key))
  )
  if (keys.length === 0) return null
  const keep = (fields: Partial<SceneNode>) =>
    Object.fromEntries(keys.map((key) => [key, Reflect.get(fields, key)])) as Partial<SceneNode>
  return {
    before: { kind: 'fields', fields: keep(before.fields) },
    after: { kind: 'fields', fields: keep(after.fields) }
  }
}

/**
 * The run's change once it ended, its after side read from the document now: what loaded after
 * an edit's step, such as the fonts that size a text layer, is part of what the run left. What it
 * changed back, as an agent undoing its own edit does, drops out.
 */
export function settleRunChanges(graph: SceneGraph, changes: RunChanges): RunChanges {
  const layers: RunChanges['layers'] = {}
  for (const [id, change] of Object.entries(changes.layers)) {
    const settled = withoutUnchanged({
      before: change.before,
      after: settledSide(change.after, graph.getNode(id))
    })
    if (settled) layers[id] = settled
  }
  const children: RunChanges['children'] = {}
  for (const [id, { before }] of Object.entries(changes.children)) {
    const after = [...(graph.getNode(id)?.childIds ?? [])]
    if (!isEqual(before, after)) children[id] = { before, after }
  }
  const settleRecords = <T>(
    records: Record<string, RunRecordChange<T>>,
    live: ReadonlyMap<string, T>
  ): Record<string, RunRecordChange<T>> =>
    Object.fromEntries(
      Object.entries(records).flatMap(([id, { before }]) => {
        const after = structuredClone(live.get(id) ?? null)
        return isEqual(before, after) ? [] : [[id, { before, after }]]
      })
    )
  return {
    layers,
    children,
    variables: settleRecords(changes.variables, graph.variables),
    collections: settleRecords(changes.collections, graph.variableCollections),
    pageIds: changes.pageIds,
    stepCount: changes.stepCount
  }
}

/**
 * The layers among `lists` the run moved: into the parent from another, or to another place among
 * the children it kept. Siblings that shift only because a layer came or went did not move.
 */
function movedChildren({ before, after }: { before: string[]; after: string[] }): string[] {
  const kept = new Set(before)
  const stayed = after.filter((id) => kept.has(id))
  const order = before.filter((id) => stayed.includes(id))
  return after.filter((id) => !kept.has(id) || stayed.indexOf(id) !== order.indexOf(id))
}

/** How many layers and variables a run changed: the places taking it back puts back. */
export function runChangeCount(changes: RunChanges): number {
  const ids = new Set(Object.keys(changes.layers))
  for (const lists of Object.values(changes.children))
    for (const id of movedChildren(lists)) ids.add(id)
  return ids.size + Object.keys(changes.variables).length + Object.keys(changes.collections).length
}
