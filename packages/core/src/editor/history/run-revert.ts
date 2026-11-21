import { isEqual, omit, uniq } from 'es-toolkit'

import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'

import { keepOthersLayers, storeLayer, type StoredLayer } from './document-change'
import { writeRecord } from './records'
import { fieldOf, type RunChanges, type RunLayerSide } from './run-changes'

/**
 * A place taking a run back would overwrite, as someone changed it after the run (03 §2.4
 * `Conflict`): the layer, the field, what it holds now, and what taking the run back puts there.
 * `field` is `layer` for a layer someone deleted, and `children` for a child list reordered since.
 */
export interface RevertConflict {
  nodeId: string
  nodeName: string
  field: string
  current: unknown
  restoreTo: unknown
}

export interface RevertResult {
  /** The layers and variables put back, or that would be on a dry run. */
  applied: number
  conflicts: RevertConflict[]
}

export interface RevertOptions {
  /** Overwrite what someone changed since, too; otherwise those places are left as they are. */
  force?: boolean
  /** Only find what would be put back and what conflicts; the document is left alone. */
  dryRun?: boolean
}

/** Fields that say where a layer sits or where it came from, compared and restored apart. */
const PLACE_FIELDS = ['id', 'type', 'parentId', 'childIds', 'source'] as const

interface Plan {
  remove: string[]
  recreate: StoredLayer[]
  fields: { id: string; changes: Partial<SceneNode>; absent: (keyof SceneNode)[] }[]
  orders: { parentId: string; childIds: string[] }[]
  records: (() => void)[]
  conflicts: RevertConflict[]
  touched: Set<string>
}

function fieldsOf(side: RunLayerSide): Partial<SceneNode> {
  if (side.kind === 'fields') return side.fields
  if (side.kind === 'layer') return omit(side.layer, PLACE_FIELDS)
  return {}
}

/** A layer the run created goes, unless someone changed it since. */
function planRemoval(plan: Plan, live: SceneNode, made: StoredLayer, force: boolean): void {
  const now = omit(storeLayer(live), PLACE_FIELDS)
  const then = omit(made, PLACE_FIELDS)
  const changed = uniq([...Object.keys(now), ...Object.keys(then)]).filter(
    (key) => !isEqual(fieldOf(now as SceneNode, key), fieldOf(then as SceneNode, key))
  )
  for (const field of changed) {
    plan.conflicts.push({
      nodeId: live.id,
      nodeName: live.name,
      field,
      current: fieldOf(live, field),
      restoreTo: null
    })
  }
  if (changed.length > 0 && !force) return
  plan.remove.push(live.id)
  plan.touched.add(live.id)
}

/** A layer the run kept gets back the fields it changed, where nobody changed them since. */
function planFields(
  plan: Plan,
  live: SceneNode,
  sides: { before: RunLayerSide; after: RunLayerSide },
  force: boolean
): void {
  const before = fieldsOf(sides.before)
  const after = fieldsOf(sides.after)
  const changes: Partial<SceneNode> = {}
  const absent: (keyof SceneNode)[] = []
  for (const key of Object.keys(after)) {
    const now = fieldOf(live, key)
    const restoreTo = fieldOf(before as SceneNode, key)
    if (isEqual(now, restoreTo)) continue
    if (!isEqual(now, fieldOf(after as SceneNode, key))) {
      plan.conflicts.push({
        nodeId: live.id,
        nodeName: live.name,
        field: key,
        current: now,
        restoreTo
      })
      if (!force) continue
    }
    if (restoreTo === undefined) absent.push(key as keyof SceneNode)
    else Reflect.set(changes, key, structuredClone(restoreTo))
  }
  if (Object.keys(changes).length === 0 && absent.length === 0) return
  plan.fields.push({ id: live.id, changes, absent })
  plan.touched.add(live.id)
}

function planLayers(plan: Plan, graph: SceneGraph, changes: RunChanges, force: boolean): void {
  for (const [id, { before, after }] of Object.entries(changes.layers)) {
    const live = graph.getNode(id)
    if (before.kind === 'absent') {
      if (live && after.kind === 'layer') planRemoval(plan, live, after.layer, force)
      continue
    }
    if (after.kind === 'absent') {
      if (!live && before.kind === 'layer') {
        plan.recreate.push(before.layer)
        plan.touched.add(id)
      }
      continue
    }
    if (!live) {
      // Deleted since: there is nothing left to give its fields back to.
      plan.conflicts.push({
        nodeId: id,
        nodeName: id,
        field: 'layer',
        current: null,
        restoreTo: null
      })
      continue
    }
    planFields(plan, live, { before, after }, force)
  }
}

/**
 * A child list goes back to the order the run found, where its layers are not in that order now.
 * It conflicts only when the layers the run left there were reordered since; layers someone
 * added or removed meanwhile do not count.
 */
function planChildren(plan: Plan, graph: SceneGraph, changes: RunChanges, force: boolean): void {
  const recreated = new Set(plan.recreate.map((layer) => layer.id))
  for (const [parentId, { before, after }] of Object.entries(changes.children)) {
    const parent = graph.getNode(parentId)
    if (!parent) continue
    const target = before.filter((id) => recreated.has(id) || graph.getNode(id))
    const there = new Set(before)
    if (
      isEqual(
        parent.childIds.filter((id) => there.has(id)),
        target
      )
    )
      continue
    const left = new Set(after)
    const now = new Set(parent.childIds)
    const reordered = !isEqual(
      parent.childIds.filter((id) => left.has(id)),
      after.filter((id) => now.has(id))
    )
    if (reordered) {
      plan.conflicts.push({
        nodeId: parentId,
        nodeName: parent.name,
        field: 'children',
        current: [...parent.childIds],
        restoreTo: before
      })
      if (!force) continue
    }
    plan.orders.push({ parentId, childIds: target })
    plan.touched.add(parentId)
  }
}

function planRecords(plan: Plan, graph: SceneGraph, changes: RunChanges, force: boolean): void {
  const kinds = [
    {
      live: graph.variables,
      records: changes.variables,
      willChange: (id: string) => graph.willChangeVariable(id)
    },
    {
      live: graph.variableCollections,
      records: changes.collections,
      willChange: (id: string) => graph.willChangeCollection(id)
    }
  ] as const
  for (const kind of kinds) {
    const live: Map<string, object> = kind.live
    for (const [id, { before, after }] of Object.entries<{
      before: object | null
      after: object | null
    }>(kind.records)) {
      const now = live.get(id) ?? null
      if (isEqual(now, before)) continue
      const name = now && 'name' in now && typeof now.name === 'string' ? now.name : id
      if (!isEqual(now, after)) {
        plan.conflicts.push({
          nodeId: id,
          nodeName: name,
          field: 'variable',
          current: now,
          restoreTo: before
        })
        if (!force) continue
      }
      plan.records.push(() => {
        kind.willChange(id)
        writeRecord(live, id, before)
      })
      plan.touched.add(id)
    }
  }
}

/** Creates layers the run deleted, each once its parent is there, parents first. */
function recreate(graph: SceneGraph, layers: StoredLayer[]): void {
  let waiting = layers
  while (waiting.length > 0) {
    const ready = waiting.filter((layer) => layer.parentId && graph.getNode(layer.parentId))
    if (ready.length === 0) return
    for (const layer of ready) {
      const { id, type, parentId, childIds: _childIds, ...fields } = structuredClone(layer)
      graph.createNodeWithId(id, type, parentId, { ...fields, childIds: [] })
    }
    waiting = waiting.filter((layer) => !ready.includes(layer))
  }
}

/**
 * Takes a run back (04 §4.4): a layer it created is deleted, one it deleted is made again, and a
 * field it changed gets its earlier value, each only where the document still holds what the run
 * left. Where someone changed a place since, that place is a conflict and stays as it is, unless
 * `force` overwrites it too. Run inside an edit, so taking it back is one undo step.
 */
export function revertRunChanges(
  graph: SceneGraph,
  changes: RunChanges,
  { force = false, dryRun = false }: RevertOptions = {}
): RevertResult {
  const plan: Plan = {
    remove: [],
    recreate: [],
    fields: [],
    orders: [],
    records: [],
    conflicts: [],
    touched: new Set()
  }
  planLayers(plan, graph, changes, force)
  planChildren(plan, graph, changes, force)
  planRecords(plan, graph, changes, force)
  const result = { applied: plan.touched.size, conflicts: plan.conflicts }
  if (dryRun) return result

  for (const write of plan.records) write()
  recreate(graph, plan.recreate)
  // Parents first, as their lists were recorded, so a layer never moves under its own child.
  for (const { parentId, childIds } of plan.orders) {
    for (const [index, childId] of childIds.entries()) {
      if (graph.getNode(parentId)?.childIds[index] !== childId)
        graph.insertChildAt(childId, parentId, index)
    }
  }
  // Layers someone else put into one the run made stay, moved out to where it was.
  keepOthersLayers(
    graph,
    plan.remove.map((id) => ({ id }))
  )
  for (const id of plan.remove) graph.deleteNode(id)
  for (const { id, changes: fields, absent } of plan.fields)
    graph.restoreNodeProperties(id, fields, absent)
  graph.clearAbsPosCache()
  return result
}
