<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'

import { readCodeLayer } from '@open-pencil/scene-graph/code-layers'

import { boardValues } from '@/app/code-layers/board'
import { coverPoster } from '@/app/code-layers/poster'
import { mountCodeLayerFrame, type CodeLayerFrame } from '@/app/code-layers/runtime/frame'
import { useEditorStore } from '@/app/editor/active-store'
import type { AnimLayer } from '@/app/threads/mock/anim'

/**
 * A code layer playing on the canvas (fork, docs/05 §10): its code in a sandboxed frame over the
 * layer, at the layer's own size and scaled with the zoom. Stopped, there is no frame, and the
 * canvas shows the layer's poster; while it plays the poster is hidden under it, so a layer with
 * a transparent background does not show its still through the motion.
 */
const {
  layer,
  width,
  height,
  zoom,
  hovered = false,
  touched = false
} = defineProps<{
  layer: AnimLayer
  width: number
  height: number
  zoom: number
  hovered?: boolean
  /** Takes the pointer, as a page does, instead of leaving it to the canvas. */
  touched?: boolean
}>()

const store = useEditorStore()
const host = useTemplateRef<HTMLDivElement>('host')
const frame = shallowRef<CodeLayerFrame | null>(null)
/** What the frame was started with, so a change restarts it only when the picture changes. */
let started: { code: string; origins: string } | null = null
let poster: string | null = null

const running = computed(() => layer.playing || (layer.common.hoverPlay && hovered))
const field = computed(() => {
  void store.state.sceneVersion
  const node = store.graph.getNode(layer.nodeId)
  return node ? readCodeLayer(node) : undefined
})

function hidePoster(hash: string | null) {
  if (poster && poster !== hash) coverPoster(store, poster, layer.nodeId, false)
  poster = hash
  if (hash) coverPoster(store, hash, layer.nodeId, true)
}

function stop() {
  frame.value?.dispose()
  frame.value = null
  started = null
  hidePoster(null)
}

async function start() {
  const current = field.value
  const container = host.value
  if (!current || !container) return
  stop()
  const mounted = mountCodeLayerFrame(
    container,
    { code: current.code, importmapOrigins: current.importmapOrigins, params: boardValues(layer) },
    { width, height }
  )
  frame.value = mounted
  started = { code: current.code, origins: current.importmapOrigins.join(' ') }
  try {
    await mounted.ready
  } catch (error) {
    // The frame stays, showing what the code drew. A frame already replaced says nothing.
    if (frame.value === mounted) console.warn(`Code layer "${layer.name}" did not start`, error)
  }
  if (frame.value !== mounted || !running.value) return
  hidePoster(current.poster?.imageHash ?? null)
  mounted.play({ speed: layer.common.speed, loop: layer.common.loop, delayMs: layer.common.delay })
}

// Playing starts it, from the beginning each time the play button bumps its run; one watcher,
// since pressing play does both at once.
watch(
  [running, () => layer.run],
  ([on]) => {
    if (on) void start()
    else stop()
  },
  { flush: 'post' }
)
// One shown again while it plays starts once its host is there, which an immediate watcher is not
// late enough for.
onMounted(() => {
  if (running.value) void start()
})

// New code starts over; new values reach the running code at once.
watch(field, (current) => {
  if (!running.value || !current || !started) return
  if (current.code !== started.code || current.importmapOrigins.join(' ') !== started.origins) {
    void start()
    return
  }
  // A poster taken again while it plays is hidden as the old one was.
  const hash = current.poster?.imageHash ?? null
  if (poster !== null && hash !== poster) hidePoster(hash)
})
watch(
  () => boardValues(layer),
  (values) => frame.value?.setParams(values),
  { deep: true }
)
watch(
  () => ({ ...layer.common }),
  (common) => frame.value?.play({ speed: common.speed, loop: common.loop, delayMs: 0 })
)
watch(
  () => [width, height],
  () => frame.value?.resize({ width, height })
)

// The frame leaves the pointer to the canvas until the layer is double-clicked, and gives the keys
// back with it: a frame still focused would keep them.
watch([frame, () => touched] as const, ([current, on]) => {
  if (!current) return
  current.element.style.pointerEvents = on ? 'auto' : 'none'
  if (!on) current.element.blur()
})

onBeforeUnmount(stop)
</script>

<template>
  <div
    ref="host"
    data-code-layer-player
    :data-node-id="layer.nodeId"
    class="origin-top-left"
    :style="{ width: `${width}px`, height: `${height}px`, transform: `scale(${zoom})` }"
  />
</template>
