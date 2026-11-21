import { isEqual } from 'es-toolkit/predicate'
import { watch } from 'vue'

import {
  checkParam,
  codeLayerPosterPaint,
  orderedParams,
  readCodeLayer,
  withCodeLayer,
  type CodeLayer,
  type CodeLayerPlayback,
  type ParamSpec,
  type ParamValue
} from '@open-pencil/scene-graph/code-layers'
import { copyFills } from '@open-pencil/scene-graph/copy'
import { computeImageHash } from '@open-pencil/scene-graph/images'

import type { EditorStore } from '@/app/editor/active-store'
import { anim, type AnimCommon, type AnimLayer, type AnimParam } from '@/app/threads/mock/anim'
import { threadById } from '@/app/threads/mock/store'

import { checkCodeLayer } from './check'

/*
 * The document's code layers on the animation board (fork, docs/05 §10): each one on the current
 * page is an animation the console, the play buttons, and the playing bar show, with the items
 * its author wrote and the editor's own playback items. What a person changes there is written
 * back to the layer as an edit, so it is saved and undone like any other.
 */

/** The color a code layer shows in the console without a thread to take one from. */
const DEFAULT_COLOR = '#7c3aed'
const EASINGS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out']

function stepOf(spec: Extract<ParamSpec, { type: 'number' }>): number {
  if (spec.multipleOf) return spec.multipleOf
  const span = (spec.maximum ?? 0) - (spec.minimum ?? 0)
  // About a hundred steps across the range, at a round size.
  return span > 0 ? 10 ** Math.floor(Math.log10(span / 100)) : 1
}

type NumberSpec = Extract<ParamSpec, { type: 'number' | 'integer' }>
type StringSpec = Extract<ParamSpec, { type: 'string' }>

/** A number item: a slider when it has a range, typed when it has none. */
function numberParam(name: string, label: string, spec: NumberSpec, value: ParamValue): AnimParam {
  const number = typeof value === 'number' ? value : spec.default
  const unit = spec.type === 'number' ? (spec['x-ui']?.unit ?? '') : ''
  const step = spec.type === 'integer' ? 1 : stepOf(spec)
  if (spec.minimum !== undefined && spec.maximum !== undefined) {
    return {
      key: name,
      label,
      type: 'range',
      min: spec.minimum,
      max: spec.maximum,
      step,
      unit,
      value: number
    }
  }
  return { key: name, label, type: 'number', step, unit, value: number }
}

function stringParam(name: string, label: string, spec: StringSpec, value: ParamValue): AnimParam {
  const text = typeof value === 'string' ? value : spec.default
  if ('enum' in spec) {
    return {
      key: name,
      label,
      type: 'select',
      options: spec.enum,
      labels: spec['x-ui']?.labels,
      value: text
    }
  }
  if (!('format' in spec)) return { key: name, label, type: 'text', value: text }
  if (spec.format === 'color') return { key: name, label, type: 'color', value: text }
  const options = EASINGS.includes(text) ? EASINGS : [...EASINGS, text]
  return { key: name, label, type: 'select', options, value: text }
}

/** One item of a code layer as the console shows it. */
function animParam(name: string, spec: ParamSpec, value: ParamValue): AnimParam {
  const label = spec['x-ui']?.label ?? name
  if (spec.type === 'boolean') return { key: name, label, type: 'toggle', value: value === true }
  return spec.type === 'string'
    ? stringParam(name, label, spec, value)
    : numberParam(name, label, spec, value)
}

function commonOf(playback: CodeLayerPlayback): AnimCommon {
  return {
    speed: playback.speed,
    loop: playback.loop,
    hoverPlay: playback.hoverPlay,
    delay: playback.delayMs
  }
}

/** The code layers on the page on screen, with what each holds. */
function pageCodeLayers(store: EditorStore): { id: string; name: string; layer: CodeLayer }[] {
  const pageId = store.state.currentPageId
  return [...store.graph.getAllNodes()].flatMap((node) => {
    const layer = readCodeLayer(node)
    if (!layer || !store.graph.isDescendant(node.id, pageId)) return []
    return [{ id: node.id, name: node.name, layer }]
  })
}

/**
 * Brings the board up to date with the document: a code layer new on the page joins it, one that
 * went leaves, and each shows its current values, as after an undo. Whether one plays is the
 * board's own and is kept.
 */
export function syncCodeLayerBoard(store: EditorStore) {
  const found = pageCodeLayers(store)
  const ids = new Set(found.map((entry) => entry.id))
  for (const [id, layer] of anim.layers) {
    if (layer.source === 'code' && !ids.has(id)) {
      anim.layers.delete(id)
      anim.order = anim.order.filter((other) => other !== id)
    }
  }
  for (const { id, name, layer } of found) {
    const threadId = layer.generatedBy?.thread ?? ''
    const params = orderedParams(layer.paramsSchema).map(([key, spec]) =>
      animParam(key, spec, layer.params[key] ?? spec.default)
    )
    const common = commonOf(layer.playback)
    const existing = anim.layers.get(id)
    if (existing) {
      existing.name = name
      if (!isEqual(existing.params, params)) existing.params = params
      if (!isEqual(existing.common, common)) existing.common = common
      continue
    }
    anim.layers.set(id, {
      nodeId: id,
      name,
      kind: 'code',
      source: 'code',
      color: threadById(threadId)?.agent.color ?? DEFAULT_COLOR,
      params,
      common,
      playing: false,
      run: 0,
      threadId
    })
  }
}

/**
 * Writes `next` to the code layer `id` as one edit; calls sharing `key` make one step. The fill
 * goes with it as it is, so undoing the step also puts back a poster taken again into it, since
 * a joined step undoes as its first change does.
 */
function writeLayer(store: EditorStore, id: string, next: CodeLayer, label: string, key: string) {
  const node = store.graph.getNode(id)
  if (!node) return
  store.undo.runBatch(
    label,
    () =>
      store.updateNodeWithUndo(
        id,
        { pluginData: withCodeLayer(node, next), fills: copyFills(node.fills) },
        label
      ),
    key
  )
}

/**
 * Writes what the console changed on the board's copy of a code layer to the layer itself: each
 * value its schema allows, and the playback items. Nothing is written when they already agree.
 */
export function writeBoardChanges(store: EditorStore, board: AnimLayer) {
  const node = store.graph.getNode(board.nodeId)
  const layer = node && readCodeLayer(node)
  if (!layer) return
  const params = { ...layer.params }
  let changedParam: string | null = null
  for (const param of board.params) {
    const spec = layer.paramsSchema.properties[param.key] as ParamSpec | undefined
    if (!spec || layer.params[param.key] === param.value) continue
    const checked = checkParam(spec, param.value)
    if (!checked.ok) continue
    params[param.key] = checked.value
    changedParam = param.key
  }
  const playback: CodeLayerPlayback = {
    speed: board.common.speed,
    loop: board.common.loop,
    hoverPlay: board.common.hoverPlay,
    delayMs: board.common.delay
  }
  const playbackChanged = !isEqual(playback, layer.playback)
  if (!changedParam && !playbackChanged) return
  const next: CodeLayer = { ...layer, params, playback, updatedAt: new Date().toISOString() }
  const key = changedParam
    ? `code-layer:${board.nodeId}:${changedParam}`
    : `code-layer:${board.nodeId}:playback`
  const label = changedParam ? 'Change animation value' : 'Change animation playback'
  writeLayer(store, board.nodeId, next, label, key)
  if (changedParam) schedulePoster(store, board.nodeId, label, key)
}

/** How long values must stay still before the poster is taken again, as a slider settles. */
const POSTER_SETTLE_MS = 700
const posterTimers = new Map<string, ReturnType<typeof setTimeout>>()

function schedulePoster(store: EditorStore, id: string, label: string, key: string) {
  clearTimeout(posterTimers.get(id))
  posterTimers.set(
    id,
    setTimeout(() => {
      posterTimers.delete(id)
      void retakePoster(store, id, label, key)
    }, POSTER_SETTLE_MS)
  )
}

/**
 * Takes the poster again for the values a person set, so the still shows them. It is written
 * with the values' own key, joining their step when nothing came between, so undo takes both
 * back together; values or code that changed while it was taken leave it unused.
 */
async function retakePoster(store: EditorStore, id: string, label: string, key: string) {
  const node = store.graph.getNode(id)
  const layer = node && readCodeLayer(node)
  if (!node || !layer) return
  const check = await checkCodeLayer(layer, { width: node.width, height: node.height })
  if (!check.ok || !check.still.ok) return
  const now = store.graph.getNode(id)
  const current = now && readCodeLayer(now)
  if (!now || !current || current.code !== layer.code || !isEqual(current.params, layer.params))
    return
  // Only beside the change it shows: after an undo, or another edit, it would be a step of its
  // own, which clears what redo had.
  if (store.undo.peekUndo()?.coalesceKey !== key) return
  const hash = computeImageHash(check.still.bytes)
  store.graph.images.set(hash, check.still.bytes)
  const next: CodeLayer = {
    ...current,
    poster: {
      imageHash: hash,
      atMs: 0,
      capturedAt: new Date().toISOString(),
      method: check.still.method
    }
  }
  store.undo.runBatch(
    label,
    () =>
      store.updateNodeWithUndo(
        id,
        { pluginData: withCodeLayer(now, next), fills: [codeLayerPosterPaint(hash)] },
        label
      ),
    key
  )
}

/** A code layer's values and playback as the board shows them, for its running frame. */
export function boardValues(board: AnimLayer): Record<string, ParamValue> {
  return Object.fromEntries(board.params.map((param) => [param.key, param.value]))
}

/**
 * Keeps the board and the document's code layers in step while the canvas shows them: the board
 * follows every edit and page switch, and what the console changes becomes an edit.
 */
export function useCodeLayerBoard(store: EditorStore) {
  watch(
    () => [store.state.sceneVersion, store.state.currentPageId],
    () => syncCodeLayerBoard(store),
    { immediate: true }
  )
  watch(
    () =>
      [...anim.layers.values()]
        .filter((layer) => layer.source === 'code')
        .map((layer) => ({ layer, values: boardValues(layer), common: { ...layer.common } })),
    (entries) => {
      for (const { layer } of entries) writeBoardChanges(store, layer)
    },
    { deep: true }
  )
}
