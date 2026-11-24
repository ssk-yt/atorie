<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'

import { errorMessage } from '@open-pencil/std/errors'

import { takeOverLive } from '@/app/threads/live/takeover'
import { mockUI, type MockThread } from '@/app/threads/mock/store'

/**
 * Offers to go on with a thread here when the machine running it went silent (05 §9.3): first
 * the offer, then what it does, then the takeover. `taken` runs after a takeover that went
 * through, for the composer to send what waits in it; it is a callback, not an event, since the
 * offer is gone by then.
 */
const { thread, taken } = defineProps<{ thread: MockThread; taken: () => void }>()

const confirming = ref(false)
const taking = ref(false)
const failed = ref<string | null>(null)

/** The window grew: it moves up, if it must, so the canvas toolbar does not cover the offer. */
async function keepClear() {
  await nextTick()
  mockUI.lift = thread.id
}
onMounted(keepClear)
watch([confirming, failed], keepClear)

async function takeOver() {
  taking.value = true
  failed.value = null
  const then = taken
  try {
    await takeOverLive(thread)
    confirming.value = false
    then()
  } catch (error) {
    failed.value = errorMessage(error)
  } finally {
    taking.value = false
  }
}
</script>

<template>
  <div
    class="mb-1.5 rounded border border-warning-border bg-warning-bg p-2 text-2xs"
    data-test-id="thread-takeover"
  >
    <div class="flex items-center gap-2">
      <span class="min-w-0 flex-1 text-warning"
        >{{ thread.runner?.user }} のマシンが 5 分以上応答しません</span
      >
      <button
        v-if="!confirming"
        type="button"
        class="flex shrink-0 items-center gap-1 rounded bg-hover px-2 py-1 text-surface"
        data-test-id="thread-takeover-offer"
        @click="confirming = true"
      >
        <icon-lucide-arrow-right-left class="size-3" aria-hidden="true" />
        自分のマシンで続ける
      </button>
    </div>
    <template v-if="confirming">
      <div class="mt-1.5 text-surface">
        {{ thread.runner?.user }}
        のマシンでのランは止まったものとして扱い、最後に記録された所からこのマシンで続けます。{{
          thread.runner?.user
        }}
        のマシンが戻っても、そちらのランは止まります。
      </div>
      <div class="mt-1.5 flex flex-wrap gap-1.5">
        <button
          type="button"
          class="rounded bg-accent px-2 py-1 text-white disabled:opacity-40"
          :disabled="taking"
          data-test-id="thread-takeover-confirm"
          @click="takeOver"
        >
          このマシンで続ける
        </button>
        <button
          type="button"
          class="rounded px-2 py-1 text-muted hover:bg-hover"
          @click="confirming = false"
        >
          やめる
        </button>
      </div>
    </template>
    <div v-if="failed" role="alert" class="mt-1.5 text-error">{{ failed }}</div>
  </div>
</template>
