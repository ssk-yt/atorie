<script setup lang="ts">
import { groupBy } from 'es-toolkit'
import { computed, ref } from 'vue'

import { propertiesTab } from '@/app/ai/chat/panel'
import { useComments } from '@/app/comments/use'
import { useEditorStore } from '@/app/editor/active-store'
import { threadsLive } from '@/app/threads/enabled'
import { showThreadInIsle, visitThreadIsle } from '@/app/threads/isles'
import { openInboxDocument, readAllInbox, readInboxItem } from '@/app/threads/live/inbox'
import { flyTo } from '@/app/threads/mock/camera'
import {
  dismiss,
  inbox,
  inboxShown,
  markAllRead,
  type InboxFilter,
  type InboxItem
} from '@/app/threads/mock/inbox'
import {
  AGENTS,
  FLASH_MS,
  flashLine,
  mockUI,
  openThread,
  threadAnchorId,
  threadById,
  type MockThread
} from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'
import InboxKindIcon from './InboxKindIcon.vue'
import MentionText from './MentionText.vue'

/**
 * The notifications, grouped by document: mentions and replies from comments, and what agents
 * ask for or finished. A permission request can be answered right here; anything else opens
 * where it happened.
 */
const { variant } = defineProps<{ variant: 'popover' | 'panel' }>()
const emit = defineEmits<{ opened: [] }>()
const store = useEditorStore()
const comments = useComments()

const FILTERS: { value: InboxFilter; title: string }[] = [
  { value: 'all', title: 'すべて' },
  { value: 'mention', title: 'メンション' },
  { value: 'reply', title: '返信' },
  { value: 'ai', title: 'AI(許可待ち・質問・完了)' }
]
const KIND_TITLE = {
  mention: 'あなたをメンション',
  reply: 'あなたのスレッドに返信',
  permission: '許可を待っています',
  question: 'あなたに質問しています',
  done: '完了しました',
  continued: 'あなたのスレッドを続けました',
  takeover: 'あなたのスレッドの実行を引き継ぎました'
} as const

const groups = computed(() => {
  const byDoc = groupBy(inboxShown.value, (item) => item.document ?? '')
  // The open document first, then the others as they come.
  return Object.entries(byDoc)
    .toSorted(([a], [b]) => Number(b === '') - Number(a === ''))
    .map(([doc, items]) => ({ doc, items }))
})

/** The open document's name, for its group; the mock has its own. */
const openName = computed(() => (threadsLive ? store.state.documentName || 'Untitled' : 'Demo'))

function color(item: InboxItem) {
  return item.agent ? AGENTS[item.from]?.color : undefined
}

/** The item that just said it opens elsewhere, for a moment. */
const elsewhere = ref<string | null>(null)

/** Where a layer shows with room for its window beside it. */
function reveal(nodeId: string) {
  store.select([nodeId])
  const b = store.graph.getAbsoluteBounds(nodeId)
  store.zoomToBounds(b.x - 80, b.y - 80, b.x + b.width + 900, b.y + b.height + 80, { maxZoom: 1 })
}

/** Opens where it happened: the thread at the line it is about, or the comment's card. */
async function open(item: InboxItem) {
  if (threadsLive) void readInboxItem(item)
  else item.unread = false
  if (!item.document) {
    // A jump shows the one place it is about: windows from earlier jumps close.
    mockUI.openWindows.clear()
    mockUI.listFor = null
  }
  if (item.document && threadsLive) {
    // Another Cloud document: it opens in its tab.
    await openInboxDocument(item)
    emit('opened')
    return
  }
  if (item.document) {
    // In the app this switches to (or opens) that document's tab, then does the same.
    elsewhere.value = item.id
    setTimeout(() => elsewhere.value === item.id && (elsewhere.value = null), FLASH_MS)
    return
  }
  if (item.commentThreadId) {
    // A Cloud comment: its card opens at its pin.
    const comment = comments.threads.value.find((c) => c.id === item.commentThreadId)
    if (comment) {
      const pin = comments.pinPosition(comment)
      await flyTo(store, () => store.centerOn(pin.x, pin.y))
      await comments.focusThread(comment.id)
    }
    emit('opened')
    return
  }
  if (item.commentQuote) {
    const quote = item.commentQuote
    const comment = comments.threads.value.find(
      (c) =>
        !c.deleted &&
        (c.text.includes(quote) || c.replies.some((r) => !r.deleted && r.text.includes(quote)))
    )
    if (comment) {
      // One glide to the pin, at the layer's zoom when it has one; the card opens on arrival.
      const pin = comments.pinPosition(comment)
      await flyTo(store, () => {
        if (comment.nodeId) reveal(comment.nodeId)
        store.centerOn(pin.x, pin.y)
      })
      await comments.focusThread(comment.id)
    }
    emit('opened')
    return
  }
  const thread = item.threadId ? threadById(item.threadId) : undefined
  if (!thread) return
  await openFromInbox(thread)
  if (item.quote) {
    flashLine(thread.id, item.quote)
  }
  emit('opened')
}

/** Goes to what a thread is about, in its isle, and opens its window there or its docked tab. */
async function openFromInbox(thread: MockThread) {
  await visitThreadIsle(store, thread)
  // A docked thread opens in its tab in the right panel rather than as a window.
  const pane = mockUI.dock.panes.find((p) => p.tabs.includes(thread.id))
  if (pane) {
    pane.active = thread.id
    mockUI.focused = thread.id
    propertiesTab.value = 'ai'
  }
  const nodeId = threadAnchorId(store, thread)
  const origin = thread.originComment?.id
    ? comments.threads.value.find((c) => c.id === thread.originComment?.id)
    : undefined
  if (nodeId) await flyTo(store, () => reveal(nodeId))
  else if (origin) {
    const pin = comments.pinPosition(origin)
    await flyTo(store, () => store.centerOn(pin.x, pin.y))
  }
  comments.closeCard()
  if (pane) return
  if (nodeId || origin) openThread(thread.id)
  else await showThreadInIsle(store, thread)
}
</script>

<template>
  <div
    class="flex min-h-0 flex-col text-xs"
    :class="variant === 'panel' ? 'flex-1' : 'max-h-[70vh]'"
  >
    <!-- Filters and actions -->
    <div class="flex shrink-0 items-center gap-0.5 border-b border-border px-2 py-1.5 text-muted">
      <span v-if="variant === 'popover'" class="me-2 font-semibold text-surface">受信箱</span>
      <Tip v-for="f in FILTERS" :key="f.value" :label="f.title"
        ><button
          :aria-label="f.title"
          type="button"
          class="rounded p-1 hover:bg-hover hover:text-surface data-[on]:bg-hover data-[on]:text-surface"
          :data-on="inbox.filter === f.value || undefined"
          @click="inbox.filter = f.value"
        >
          <icon-lucide-inbox v-if="f.value === 'all'" class="size-3.5" aria-hidden="true" />
          <icon-lucide-at-sign
            v-else-if="f.value === 'mention'"
            class="size-3.5"
            aria-hidden="true"
          />
          <icon-lucide-reply v-else-if="f.value === 'reply'" class="size-3.5" aria-hidden="true" />
          <icon-lucide-sparkles v-else class="size-3.5" aria-hidden="true" /></button
      ></Tip>
      <span class="flex-1" />
      <Tip label="未読だけ"
        ><button
          aria-label="未読だけ"
          type="button"
          class="rounded p-1 hover:bg-hover hover:text-surface data-[on]:bg-hover data-[on]:text-primary"
          :data-on="inbox.onlyUnread || undefined"
          @click="inbox.onlyUnread = !inbox.onlyUnread"
        >
          <icon-lucide-mail class="size-3.5" aria-hidden="true" /></button
      ></Tip>
      <Tip label="すべて既読にする"
        ><button
          aria-label="すべて既読にする"
          type="button"
          class="rounded p-1 hover:bg-hover hover:text-surface"
          @click="threadsLive ? readAllInbox() : markAllRead()"
        >
          <icon-lucide-check-check class="size-3.5" aria-hidden="true" /></button
      ></Tip>
    </div>

    <div class="min-h-0 flex-1 overflow-auto" @wheel.stop>
      <p v-if="groups.length === 0" class="p-6 text-center text-muted">
        <icon-lucide-inbox class="mx-auto mb-1 size-5" aria-hidden="true" />
      </p>
      <section v-for="group in groups" :key="group.doc">
        <h3
          class="sticky top-0 z-10 flex items-center gap-1.5 bg-panel px-3 pt-2 pb-1 text-2xs text-muted"
        >
          <icon-lucide-file class="size-3" aria-hidden="true" />
          <span class="truncate">{{ group.doc || openName }}</span>
          <span v-if="!group.doc" class="rounded bg-hover px-1 text-[0.6rem]">開いている文書</span>
        </h3>
        <Tip
          v-for="item in group.items"
          :key="item.id"
          :label="item.document ? `${item.document} を開く` : '開く'"
          ><article
            class="group/item relative flex cursor-pointer gap-2.5 px-3 py-2 hover:bg-hover"
            @click="open(item)"
          >
            <!-- Who, with what happened as a badge -->
            <span class="relative mt-0.5 flex h-fit shrink-0">
              <Avatar :name="item.from" :color="color(item)" :ai="item.agent" size="lg" />
              <!-- What happened, at the top-left: the bottom-right is the agent's mark -->
              <Tip :label="KIND_TITLE[item.kind]"
                ><span
                  class="absolute -inset-s-1.5 -top-1 flex size-4 items-center justify-center rounded-full bg-accent text-white ring-2 ring-panel"
                >
                  <InboxKindIcon :kind="item.kind" class="size-2.5" /> </span
              ></Tip>
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1 text-2xs text-muted">
                <span class="font-medium text-surface">{{ item.from }}</span>
                <!-- In someone else's thread: whose machine runs it -->
                <Tip v-if="item.runner" :label="`${item.runner} のマシンで動いているスレッド`"
                  ><span class="flex shrink-0 items-center gap-0.5">
                    <Avatar :name="item.runner" size="sm" />{{ item.runner }}
                  </span></Tip
                >
                <span>·</span>
                <span class="truncate">{{ item.where }}</span>
                <span class="ms-auto flex shrink-0 items-center gap-1.5">
                  {{ item.at }}
                  <Tip v-if="item.unread" label="未読"
                    ><span class="size-1.5 rounded-full bg-accent"
                  /></Tip>
                </span>
              </div>
              <p class="mt-0.5 line-clamp-2" :class="item.unread ? 'text-surface' : 'text-muted'">
                <MentionText :text="item.text" />
              </p>
              <p
                v-if="elsewhere === item.id"
                class="mt-1 flex items-center gap-1 text-2xs text-warning"
              >
                <icon-lucide-external-link class="size-3" aria-hidden="true" />
                「{{ item.document }}」のタブで開きます(モックには他の文書がありません)
              </p>
              <!-- A permission can be answered without opening the thread -->
              <div
                v-if="item.kind === 'permission'"
                class="mt-1.5 flex items-center gap-1.5"
                @click.stop
              >
                <code class="rounded bg-black/30 px-1 text-[0.65rem] text-surface/80">{{
                  item.tool
                }}</code>
                <Tip label="許可"
                  ><button
                    aria-label="許可"
                    type="button"
                    class="rounded bg-accent p-1 text-white"
                    @click="dismiss(item.id)"
                  >
                    <icon-lucide-check class="size-3" aria-hidden="true" /></button
                ></Tip>
                <Tip label="このスレッドでは以後許可"
                  ><button
                    aria-label="このスレッドでは以後許可"
                    type="button"
                    class="rounded bg-hover p-1"
                    @click="dismiss(item.id)"
                  >
                    <icon-lucide-check-check class="size-3" aria-hidden="true" /></button
                ></Tip>
                <Tip label="拒否"
                  ><button
                    aria-label="拒否"
                    type="button"
                    class="rounded bg-hover p-1"
                    @click="dismiss(item.id)"
                  >
                    <icon-lucide-x class="size-3" aria-hidden="true" /></button
                ></Tip>
              </div>
            </div></article
        ></Tip>
      </section>
    </div>
  </div>
</template>
