<script setup lang="ts">
import { useComments } from '@/app/comments/use'
import { useEditorStore } from '@/app/editor/active-store'
import { layerTargets } from '@/app/threads/mock/mentions'
import type { MockAttachment, MockCommentRef, MockLayerRef } from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

/**
 * What goes with a message besides its words: images as small previews, other files by name,
 * the layers selected when it is sent, and comments picked with `#`. Above the composer each
 * can be taken out; under a sent message each opens what it points to.
 */
const {
  layers = [],
  comments = [],
  attachments = [],
  removable = false
} = defineProps<{
  layers?: MockLayerRef[]
  comments?: MockCommentRef[]
  attachments?: MockAttachment[]
  removable?: boolean
}>()
const emit = defineEmits<{
  removeLayer: [id: string]
  removeComment: [id: string]
  removeAttachment: [name: string]
}>()
const store = useEditorStore()
const commentsUI = useComments()

function selectLayer(ref: MockLayerRef) {
  const id =
    ref.id && store.graph.getNode(ref.id)
      ? ref.id
      : layerTargets(store).find((t) => t.kind === 'layer' && t.name === ref.name)
  let nodeId: string | null = null
  if (typeof id === 'string') nodeId = id
  else if (id?.kind === 'layer') nodeId = id.nodeId
  if (nodeId) store.select([nodeId])
}

function openComment(ref: MockCommentRef) {
  const found = commentsUI.threads.value.find(
    (t) => t.id === ref.id || (!ref.id && t.text.includes(ref.text))
  )
  if (found) void commentsUI.focusThread(found.id)
}

const images = () => attachments.filter((a) => a.kind === 'image')
const files = () => attachments.filter((a) => a.kind !== 'image')
</script>

<template>
  <div
    v-if="layers.length || comments.length || attachments.length"
    class="flex flex-wrap items-end gap-1"
  >
    <!-- Images: a small preview each -->
    <Tip v-for="file in images()" :key="`i-${file.name}`" :label="file.name"
      ><span class="group/thumb relative">
        <img
          v-if="file.url"
          :src="file.url"
          :alt="file.name"
          class="size-10 rounded-md border border-border object-cover"
        />
        <span
          v-else
          class="flex size-10 items-center justify-center rounded-md border border-border"
          :style="{ background: file.tint ?? 'var(--color-hover)' }"
        >
          <icon-lucide-image class="size-4 text-white/60" aria-hidden="true" />
        </span>
        <Tip v-if="removable" label="添付を外す"
          ><button
            aria-label="添付を外す"
            type="button"
            class="absolute -inset-e-1.5 -top-1.5 hidden rounded-full border border-border bg-panel p-0.5 text-muted group-hover/thumb:block hover:text-surface"
            @pointerdown.stop
            @click="emit('removeAttachment', file.name)"
          >
            <icon-lucide-x class="size-2.5" aria-hidden="true" /></button
        ></Tip> </span
    ></Tip>

    <!-- Other files: by name -->
    <span
      v-for="file in files()"
      :key="`f-${file.name}`"
      class="inline-flex h-6 max-w-44 items-center gap-1 rounded-md border border-border bg-input px-1.5 text-2xs text-surface"
    >
      <icon-lucide-file class="size-3 shrink-0 text-muted" aria-hidden="true" />
      <span class="truncate">{{ file.name }}</span>
      <Tip v-if="removable" label="添付を外す"
        ><button
          aria-label="添付を外す"
          type="button"
          class="-me-0.5 rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
          @pointerdown.stop
          @click="emit('removeAttachment', file.name)"
        >
          <icon-lucide-x class="size-2.5" aria-hidden="true" /></button
      ></Tip>
    </span>

    <!-- Layers: the selection it was sent with -->
    <span
      v-for="layer in layers"
      :key="`l-${layer.id || layer.name}`"
      :data-node="layer.id"
      class="inline-flex h-6 max-w-40 items-center gap-1 rounded-md border border-accent/40 bg-accent/10 px-1.5 text-2xs text-primary"
    >
      <Tip label="このレイヤーを選択"
        ><button
          type="button"
          class="flex min-w-0 items-center gap-1"
          @pointerdown.stop
          @click="selectLayer(layer)"
        >
          <icon-lucide-frame class="size-3 shrink-0" aria-hidden="true" />
          <span class="truncate">{{ layer.name }}</span>
        </button></Tip
      >
      <Tip v-if="removable" label="このメッセージには含めない"
        ><button
          aria-label="このメッセージには含めない"
          type="button"
          class="-me-0.5 rounded p-0.5 hover:bg-hover"
          @pointerdown.stop
          @click="emit('removeLayer', layer.id)"
        >
          <icon-lucide-x class="size-2.5" aria-hidden="true" /></button
      ></Tip>
    </span>

    <!-- Comments picked with # -->
    <span
      v-for="comment in comments"
      :key="`c-${comment.id || comment.text}`"
      class="inline-flex h-6 max-w-52 items-center gap-1 rounded-md border border-border bg-input px-1.5 text-2xs text-surface"
    >
      <Tip label="このコメントを開く"
        ><button
          type="button"
          class="flex min-w-0 items-center gap-1"
          @pointerdown.stop
          @click="openComment(comment)"
        >
          <icon-lucide-message-circle class="size-3 shrink-0 text-muted" aria-hidden="true" />
          <span class="shrink-0 text-muted">{{ comment.author }}</span>
          <span class="truncate">{{ comment.text }}</span>
        </button></Tip
      >
      <Tip v-if="removable" label="外す"
        ><button
          aria-label="外す"
          type="button"
          class="-me-0.5 rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
          @pointerdown.stop
          @click="emit('removeComment', comment.id)"
        >
          <icon-lucide-x class="size-2.5" aria-hidden="true" /></button
      ></Tip>
    </span>
  </div>
</template>
