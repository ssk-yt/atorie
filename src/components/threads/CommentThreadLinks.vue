<script setup lang="ts">
import { computed } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { showThreadInIsle } from '@/app/threads/isles'
import { MOCK_THREADS, mockUI, threadAnchorId, threadById } from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'
import StateMark from './StateMark.vue'

/**
 * Inside a comment card: the AI threads this comment started, each opening beside its layer.
 * The same threads also show under the layer's star badge, so either path reaches them.
 */
const { commentId } = defineProps<{ commentId: string }>()
const store = useEditorStore()

const threads = computed(() => [
  ...(mockUI.commentThreads.get(commentId) ?? [])
    .map((id) => threadById(id))
    .filter((thread): thread is NonNullable<typeof thread> => !!thread),
  // Live threads a mention in this comment started (05 §12.1).
  ...MOCK_THREADS.filter((thread) => thread.originComment?.id === commentId && !thread.archived)
])

async function open(id: string) {
  const thread = threadById(id)
  if (thread) await showThreadInIsle(store, thread)
  const nodeId = thread ? threadAnchorId(store, thread) : null
  if (nodeId) store.select([nodeId])
}
</script>

<template>
  <div v-if="threads.length" class="flex flex-wrap items-center gap-1 px-3 pb-2">
    <Tip v-for="thread in threads" :key="thread.id" :label="`スレッドを開く: ${thread.title}`"
      ><button
        type="button"
        class="flex items-center gap-1.5 rounded-full border border-border bg-input px-2 py-0.5 text-2xs text-surface hover:bg-hover"
        @click="open(thread.id)"
      >
        <Avatar :name="thread.agent.name" :color="thread.agent.color" ai size="sm" />
        <span class="max-w-40 truncate">{{ thread.title }}</span>
        <StateMark :state="thread.state" /></button
    ></Tip>
  </div>
</template>
