<script setup lang="ts">
import { computed } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { mockUI, openThread, threadAnchorId, threadById } from '@/app/threads/mock/store'

import Avatar from './Avatar.vue'
import StateMark from './StateMark.vue'

/**
 * Inside a comment card: the AI threads this comment started, each opening beside its layer.
 * The same threads also show under the layer's star badge, so either path reaches them.
 */
const { commentId } = defineProps<{ commentId: string }>()
const store = useEditorStore()

const threads = computed(() =>
  (mockUI.commentThreads.get(commentId) ?? [])
    .map((id) => threadById(id))
    .filter((thread): thread is NonNullable<typeof thread> => !!thread)
)

function open(id: string) {
  openThread(id)
  const thread = threadById(id)
  const nodeId = thread ? threadAnchorId(store, thread) : null
  if (nodeId) store.select([nodeId])
}
</script>

<template>
  <div v-if="threads.length" class="flex flex-wrap items-center gap-1 px-3 pb-2">
    <button
      v-for="thread in threads"
      :key="thread.id"
      type="button"
      class="flex items-center gap-1.5 rounded-full border border-border bg-input px-2 py-0.5 text-2xs text-surface hover:bg-hover"
      :title="`スレッドを開く: ${thread.title}`"
      @click="open(thread.id)"
    >
      <Avatar :name="thread.agent.name" :color="thread.agent.color" ai size="sm" />
      <span class="max-w-40 truncate">{{ thread.title }}</span>
      <StateMark :state="thread.state" />
    </button>
  </div>
</template>
