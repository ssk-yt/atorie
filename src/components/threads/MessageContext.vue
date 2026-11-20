<script setup lang="ts">
import { useComments } from '@/app/comments/use'
import { useEditorStore } from '@/app/editor/active-store'
import { layerTargets } from '@/app/threads/mock/mentions'
import type { MockAttachment, MockCommentRef, MockLayerRef } from '@/app/threads/mock/store'

/**
 * What goes with a message besides its words: images as small previews, other files by name,
 * the layers selected when it is sent, and comments picked with `#`. Above the composer each
 * can be taken out; under a sent message each opens what it points to.
 */
const { layers = [], comments = [], attachments = [], removable = false } = defineProps<{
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
  const id = ref.id && store.graph.getNode(ref.id) ? ref.id : layerTargets(store).find((t) => t.kind === 'layer' && t.name === ref.name)
  const nodeId = typeof id === 'string' ? id : id && id.kind === 'layer' ? id.nodeId : null
  if (nodeId) store.select([nodeId])
}

function openComment(ref: MockCommentRef) {
  const found = commentsUI.threads.value.find((t) => t.id === ref.id || (!ref.id && t.text.includes(ref.text)))
  if (found) void commentsUI.focusThread(found.id)
}

const images = () => attachments.filter((a) => a.kind === 'image')
const files = () => attachments.filter((a) => a.kind !== 'image')
</script>

<template>
  <div v-if="layers.length || comments.length || attachments.length" class="flex flex-wrap items-end gap-1">
    <!-- Images: a small preview each -->
    <span v-for="file in images()" :key="`i-${file.name}`" class="group/thumb relative" :title="file.name">
      <img v-if="file.url" :src="file.url" :alt="file.name" class="size-10 rounded-md border border-border object-cover" />
      <span v-else class="flex size-10 items-center justify-center rounded-md border border-border" :style="{ background: file.tint ?? 'var(--color-hover)' }">
        <icon-lucide-image class="size-4 text-white/60" aria-hidden="true" />
      </span>
      <button
        v-if="removable"
        type="button"
        class="absolute -end-1.5 -top-1.5 hidden rounded-full border border-border bg-panel p-0.5 text-muted group-hover/thumb:block hover:text-surface"
        title="添付を外す"
        @pointerdown.stop
        @click="emit('removeAttachment', file.name)"
      >
        <icon-lucide-x class="size-2.5" aria-hidden="true" />
      </button>
    </span>

    <!-- Other files: by name -->
    <span v-for="file in files()" :key="`f-${file.name}`" class="inline-flex h-6 max-w-44 items-center gap-1 rounded-md border border-border bg-input px-1.5 text-2xs text-surface">
      <icon-lucide-file class="size-3 shrink-0 text-muted" aria-hidden="true" />
      <span class="truncate">{{ file.name }}</span>
      <button v-if="removable" type="button" class="-me-0.5 rounded p-0.5 text-muted hover:bg-hover hover:text-surface" title="添付を外す" @pointerdown.stop @click="emit('removeAttachment', file.name)">
        <icon-lucide-x class="size-2.5" aria-hidden="true" />
      </button>
    </span>

    <!-- Layers: the selection it was sent with -->
    <span v-for="layer in layers" :key="`l-${layer.id || layer.name}`" :data-node="layer.id" class="inline-flex h-6 max-w-40 items-center gap-1 rounded-md border border-accent/40 bg-accent/10 px-1.5 text-2xs text-primary">
      <button type="button" class="flex min-w-0 items-center gap-1" title="このレイヤーを選択" @pointerdown.stop @click="selectLayer(layer)">
        <icon-lucide-frame class="size-3 shrink-0" aria-hidden="true" />
        <span class="truncate">{{ layer.name }}</span>
      </button>
      <button v-if="removable" type="button" class="-me-0.5 rounded p-0.5 hover:bg-hover" title="このメッセージには含めない" @pointerdown.stop @click="emit('removeLayer', layer.id)">
        <icon-lucide-x class="size-2.5" aria-hidden="true" />
      </button>
    </span>

    <!-- Comments picked with # -->
    <span v-for="comment in comments" :key="`c-${comment.id || comment.text}`" class="inline-flex h-6 max-w-52 items-center gap-1 rounded-md border border-border bg-input px-1.5 text-2xs text-surface">
      <button type="button" class="flex min-w-0 items-center gap-1" title="このコメントを開く" @pointerdown.stop @click="openComment(comment)">
        <icon-lucide-message-circle class="size-3 shrink-0 text-muted" aria-hidden="true" />
        <span class="shrink-0 text-muted">{{ comment.author }}</span>
        <span class="truncate">{{ comment.text }}</span>
      </button>
      <button v-if="removable" type="button" class="-me-0.5 rounded p-0.5 text-muted hover:bg-hover hover:text-surface" title="外す" @pointerdown.stop @click="emit('removeComment', comment.id)">
        <icon-lucide-x class="size-2.5" aria-hidden="true" />
      </button>
    </span>
  </div>
</template>
