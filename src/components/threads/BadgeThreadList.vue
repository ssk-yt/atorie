<script setup lang="ts">
import { computed, ref } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { byUrgency, searchHits } from '@/app/threads/mock/order'
import {
  flashLine,
  showThread,
  threadAnchorIds,
  type MockLine,
  type MockThread
} from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'
import SearchSnippet from './SearchSnippet.vue'
import StateMark from './StateMark.vue'

/**
 * The threads of one layer, opened from its badge: what needs you first, then what runs, then
 * what waits, then what is done, newest first within each. A long list gets a search, over
 * titles and messages as in the left panel.
 */
const { nodeId, threads } = defineProps<{ nodeId: string; threads: MockThread[] }>()
const store = useEditorStore()

/** Past this many, the list is long enough to search. */
const SEARCH_FROM = 8

const query = ref('')
const needle = computed(() => query.value.trim().toLowerCase())
const hits = (thread: MockThread) => searchHits(thread, needle.value)
const shown = computed(() =>
  byUrgency(threads).filter(
    (t) =>
      !needle.value ||
      [t.title, t.agent.name, t.summary ?? '', t.stateDetail].some((f) =>
        f.toLowerCase().includes(needle.value)
      ) ||
      hits(t).length > 0
  )
)

function open(thread: MockThread, line?: MockLine) {
  showThread(thread.id)
  store.select(threadAnchorIds(store, thread))
  if (!line?.text) return
  flashLine(thread.id, line.text)
}
</script>

<template>
  <div
    class="w-72 rounded-lg border border-border bg-panel text-xs shadow-xl"
    data-test-id="badge-thread-list"
  >
    <div class="flex items-center gap-2 border-b border-border px-3 py-2">
      <span class="font-semibold text-surface"
        >{{ store.graph.getNode(nodeId)?.name }} のスレッド</span
      >
      <span class="text-muted">{{ threads.length }}</span>
      <Tip label="新しいスレッド"
        ><button
          aria-label="新しいスレッド"
          type="button"
          class="ms-auto rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
        >
          <icon-lucide-plus class="size-3.5" aria-hidden="true" /></button
      ></Tip>
    </div>
    <label
      v-if="threads.length > SEARCH_FROM"
      class="flex items-center gap-1.5 border-b border-border px-3 py-1.5"
    >
      <icon-lucide-search class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
      <input
        v-model="query"
        class="min-w-0 flex-1 bg-transparent text-xs text-surface outline-none placeholder:text-muted"
        placeholder="検索"
        @keydown.escape.stop="query = ''"
      />
      <Tip v-if="query" label="検索を消す"
        ><button
          aria-label="検索を消す"
          type="button"
          class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
          @click="query = ''"
        >
          <icon-lucide-x class="size-3" aria-hidden="true" /></button
      ></Tip>
    </label>
    <ul class="max-h-64 overflow-auto">
      <li v-if="shown.length === 0" class="px-3 py-6 text-center text-muted">
        「{{ query }}」に合うスレッドはありません
      </li>
      <li
        v-for="thread in shown"
        :key="thread.id"
        class="cursor-pointer border-b border-border/60 px-3 py-2 hover:bg-hover"
        @click="open(thread, hits(thread)[0])"
      >
        <div class="flex items-center gap-2">
          <Avatar :name="thread.agent.name" :color="thread.agent.color" ai size="sm" />
          <span class="flex-1 truncate text-surface">{{ thread.title }}</span>
          <StateMark :state="thread.state" />
        </div>
        <SearchSnippet
          v-if="hits(thread).length"
          class="ms-6"
          :text="hits(thread)[0].text ?? ''"
          :query="query"
          :author="hits(thread)[0].author"
        />
        <div v-else class="ms-6 truncate text-2xs text-muted">
          {{ thread.agent.name }} · {{ thread.updatedAtLabel
          }}<span v-if="thread.moreAnchors?.length">
            · {{ thread.moreAnchors.length + 1 }} レイヤー</span
          >
          · {{ thread.summary ?? thread.stateDetail }}
        </div>
      </li>
    </ul>
  </div>
</template>
