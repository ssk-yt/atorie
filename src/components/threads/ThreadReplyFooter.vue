<script setup lang="ts">
import { useClipboard } from '@vueuse/core'
import { uniq } from 'es-toolkit'
import { computed, ref } from 'vue'

import { threadsLive } from '@/app/threads/enabled'
import { previewLive } from '@/app/threads/live/undo'
import {
  canUndoTurn,
  turnChangeCount,
  turnConflicts,
  turnReachedOut,
  undoTurn
} from '@/app/threads/mock/rewind'
import type { MockLine, MockThread } from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

/**
 * The row under a reply, as Claude Code has it: copy, how long it took, and, under the last
 * reply, undo. Undo takes back the whole last turn (the conversation and the document changes
 * in it) and returns the message to the composer. A change someone made again since is kept
 * unless asked.
 */
const { thread, line } = defineProps<{ thread: MockThread; line: MockLine }>()
const { copy, copied } = useClipboard({ legacy: true })

const canUndo = computed(() => canUndoTurn(thread, line))
const changes = computed(() => turnChangeCount(thread))
const since = computed(() => (canUndo.value ? turnConflicts(thread) : []))
const outward = computed(() => (canUndo.value ? turnReachedOut(thread) : []))
const OUTWARD_LABEL: Record<string, string> = {
  add_comment: 'コメントを書いた',
  reply_to_comment: 'コメントに返信した',
  resolve_comment: 'コメントを解決した',
  post_to_thread: '別のスレッドに送った',
  start_thread: '別のスレッドを立てた'
}
const outwardLabel = computed(() =>
  uniq(outward.value.map((name) => OUTWARD_LABEL[name] ?? name)).join('、')
)
const confirming = ref(false)

/** With the live threads, what undoing would overwrite is looked up again before it shows. */
async function preview() {
  if (threadsLive && canUndo.value) await previewLive(thread)
}

async function undo() {
  await preview()
  if (since.value.length) {
    confirming.value = true
    return
  }
  undoTurn(thread, 'all')
}

function apply(which: 'all' | 'clean') {
  confirming.value = false
  undoTurn(thread, which)
}
</script>

<template>
  <div
    class="flex items-center gap-0.5 text-2xs text-muted"
    :class="canUndo ? '' : 'opacity-0 group-hover/line:opacity-100'"
  >
    <Tip :label="copied ? 'コピーしました' : 'コピー'"
      ><button
        :aria-label="copied ? 'コピーしました' : 'コピー'"
        type="button"
        class="rounded p-1 hover:bg-hover hover:text-surface"
        @pointerdown.stop
        @click="copy(line.text ?? '')"
      >
        <icon-lucide-check v-if="copied" class="size-3" aria-hidden="true" />
        <icon-lucide-copy v-else class="size-3" aria-hidden="true" /></button
    ></Tip>
    <!-- A turn that reached outside the thread stays: others may already have acted on it -->
    <Tip
      v-if="canUndo && outward.length"
      :label="`このやり取りは取り消せません。外へ送っています(${outwardLabel})`"
      ><span class="cursor-not-allowed rounded p-1 opacity-40">
        <icon-lucide-undo-2 class="size-3" aria-hidden="true" /> </span
    ></Tip>
    <Tip
      v-else-if="canUndo"
      :label="
        changes
          ? `最後のやり取りを取り消す(文書の変更 ${changes} か所も戻し、送った内容を入力欄に戻す)`
          : '最後のやり取りを取り消す(送った内容を入力欄に戻す)'
      "
      ><button
        :aria-label="
          changes
            ? `最後のやり取りを取り消す(文書の変更 ${changes} か所も戻し、送った内容を入力欄に戻す)`
            : '最後のやり取りを取り消す(送った内容を入力欄に戻す)'
        "
        type="button"
        class="flex items-center gap-1 rounded p-1 hover:bg-hover hover:text-surface"
        data-test-id="thread-undo-turn"
        @pointerdown.stop
        @pointerenter="preview"
        @click="undo"
      >
        <icon-lucide-undo-2 class="size-3" aria-hidden="true" />
        <icon-lucide-triangle-alert
          v-if="since.length"
          class="size-3 text-warning"
          aria-hidden="true"
        /></button
    ></Tip>
    <Tip v-if="line.elapsed" :label="`作業時間 ${line.elapsed}`"
      ><span class="px-1">{{ line.elapsed }}</span></Tip
    >
  </div>

  <!-- Something in it was changed since: ask before overwriting that -->
  <div
    v-if="confirming"
    class="rounded border border-warning-border bg-warning-bg p-2 text-2xs"
    @pointerdown.stop
  >
    <div class="mb-1 text-warning">取り消すと、後から別の人が変えた所も上書きされます</div>
    <!-- Each such spot: what it is, who changed it to what, and what undoing would set -->
    <ul class="mb-1.5 flex flex-col gap-0.5 text-surface">
      <li v-for="(change, i) in since" :key="i" class="flex flex-wrap items-center gap-x-1.5">
        <span class="font-medium">{{ change.layer }} の{{ change.prop }}</span>
        <span class="text-muted">{{
          change.changedSince?.by
            ? `${change.changedSince.by} が ${change.changedSince.at}${change.changedSince.at === 'たった今' ? '' : 'に'}`
            : '後から'
        }}</span>
        <span class="tabular-nums">{{ change.changedSince?.now }}</span>
        <span class="text-muted">に変更 → 取り消すと</span>
        <span class="tabular-nums">{{ change.before }}</span>
      </li>
    </ul>
    <div class="flex flex-wrap gap-1.5">
      <button
        type="button"
        data-test-id="thread-undo-keep"
        class="rounded bg-accent px-2 py-1 text-white"
        @click="apply('clean')"
      >
        {{ since.length === 1 ? 'そこは残して戻す' : 'それらは残して戻す' }}
      </button>
      <button
        type="button"
        data-test-id="thread-undo-all"
        class="rounded bg-hover px-2 py-1"
        @click="apply('all')"
      >
        すべて戻す
      </button>
      <button
        type="button"
        class="rounded px-2 py-1 text-muted hover:bg-hover"
        @click="confirming = false"
      >
        やめる
      </button>
    </div>
  </div>
</template>
