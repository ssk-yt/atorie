<script setup lang="ts">
import { computed, nextTick, watch } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import {
  restoreWaiting,
  takeWaiting,
  waitingLines,
  type WaitingMessage
} from '@/app/threads/live/waiting'
import { mustWait, runsElsewhere, sendWaitingNow } from '@/app/threads/live/waiting-send'
import { reselect, returnDraft } from '@/app/threads/mock/rewind'
import { mockUI, type MockThread } from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

/**
 * The messages waiting for the thread's run to end, above its input (fork, 05 §5.6): each can go
 * at once, come back to the input to be written again, or be dropped.
 */
const { thread } = defineProps<{ thread: MockThread }>()

const EDIT_LABEL = '入力欄に戻して直す'
const DROP_LABEL = '取り消す'

const store = useEditorStore()
watch(() => thread.id, restoreWaiting, { immediate: true })

const line = computed(() => waitingLines.get(thread.id))
// The window grew: it moves up, if it must, so the canvas toolbar does not cover the input.
watch(
  () => line.value?.messages.length ?? 0,
  async (count, before = 0) => {
    if (count <= before) return
    await nextTick()
    mockUI.lift = thread.id
  },
  { immediate: true }
)
const elsewhere = computed(() => runsElsewhere(thread))
const sendLabel = computed(() => {
  if (elsewhere.value) return '実行が終わったら最初に送る'
  if (line.value?.behind) return '届くのを待たずに送る'
  return line.value?.held && !mustWait(thread) ? '送る' : '今の作業を止めて、すぐ送る'
})
const heading = computed(() => {
  if (line.value?.held) return '保留中の指示(自動では送りません)'
  if (line.value?.behind) return '別のマシンでの変更が届いたら送る指示'
  // Cut off with its machine, most likely: nothing says it runs, so neither does this (05 §9.3).
  if (elsewhere.value && thread.runner?.health === 'silent')
    return '前の実行が応答しません。「自分のマシンで続ける」で送れます'
  if (elsewhere.value && thread.runner?.health)
    return '前の実行が応答しません。5 分たつと、ここで続けられます'
  return elsewhere.value ? '別のマシンでの実行が終わったら送る指示' : '実行が終わったら送る指示'
})

/** A message's words, or how many files it is when it has none. */
function wordsOf({ draft }: WaitingMessage): string {
  return draft.text.trim() || `添付 ${draft.attachments.length} 件`
}

function writeAgain(id: number) {
  const message = takeWaiting(thread.id, id)
  if (!message) return
  returnDraft(thread.id, message.draft)
  reselect(message.layers)
}
</script>

<template>
  <div v-if="line" class="mb-1.5 text-2xs" data-test-id="thread-waiting">
    <div class="px-1 pb-0.5 text-muted">
      {{ heading }}
    </div>
    <ul class="flex max-h-28 flex-col gap-0.5 overflow-auto">
      <li
        v-for="message in line.messages"
        :key="message.id"
        class="flex items-center gap-1.5 rounded bg-hover px-1.5 py-1 text-surface"
      >
        <icon-lucide-loader-circle
          v-if="message.now"
          class="size-3 shrink-0 animate-spin text-muted"
          aria-hidden="true"
        />
        <icon-lucide-pause
          v-else-if="line.held"
          class="size-3 shrink-0 text-muted"
          aria-hidden="true"
        />
        <icon-lucide-clock v-else class="size-3 shrink-0 text-muted" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate">{{ wordsOf(message) }}</span>
        <Tip v-if="!message.now" :label="sendLabel"
          ><button
            :aria-label="sendLabel"
            type="button"
            class="shrink-0 rounded p-1 text-muted hover:bg-panel hover:text-surface"
            data-test-id="thread-waiting-now"
            @click="sendWaitingNow(store, thread, message.id)"
          >
            <icon-lucide-arrow-up class="size-3" aria-hidden="true" /></button
        ></Tip>
        <Tip :label="EDIT_LABEL"
          ><button
            :aria-label="EDIT_LABEL"
            type="button"
            class="shrink-0 rounded p-1 text-muted hover:bg-panel hover:text-surface"
            data-test-id="thread-waiting-edit"
            @click="writeAgain(message.id)"
          >
            <icon-lucide-pencil class="size-3" aria-hidden="true" /></button
        ></Tip>
        <Tip :label="DROP_LABEL"
          ><button
            :aria-label="DROP_LABEL"
            type="button"
            class="shrink-0 rounded p-1 text-muted hover:bg-panel hover:text-surface"
            data-test-id="thread-waiting-drop"
            @click="takeWaiting(thread.id, message.id)"
          >
            <icon-lucide-x class="size-3" aria-hidden="true" /></button
        ></Tip>
      </li>
    </ul>
  </div>
</template>
