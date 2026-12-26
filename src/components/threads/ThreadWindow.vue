<script setup lang="ts">
import { useNow } from '@vueuse/core'
import { computed, nextTick, onMounted, onUnmounted, useTemplateRef, watch } from 'vue'

import { vTestId } from '@open-pencil/vue/testing'

import { useComments } from '@/app/comments/use'
import { useEditorStore } from '@/app/editor/active-store'
import { threadsLive } from '@/app/threads/enabled'
import { threadsRunIn } from '@/app/threads/live/access'
import { chooseThreadAgent, waitsForFirstMessage } from '@/app/threads/live/agent-choice'
import { composerStandIn } from '@/app/threads/live/availability'
import { placeWindow } from '@/app/threads/live/hints'
import { BROWSER_INSTALL } from '@/app/threads/live/labels'
import { elapsedLabel, isEmptyReply, threadProgress } from '@/app/threads/live/progress'
import { respondLive } from '@/app/threads/live/session'
import { archiveWithUndo } from '@/app/threads/mock/archive'
import {
  AGENTS,
  canArchive,
  closeThread,
  dockThread,
  mockUI,
  openThread,
  type MockThread,
  undockThread
} from '@/app/threads/mock/store'
import ChatMarkdown from '@/components/chat/ChatMarkdown.vue'
import IconButton from '@/components/ui/button/IconButton.vue'
import Tip from '@/components/ui/overlay/Tip.vue'

import AgentPickerMenu from './AgentPickerMenu.vue'
import Avatar from './Avatar.vue'
import CompactionMark from './CompactionMark.vue'
import MentionText from './MentionText.vue'
import MessageContext from './MessageContext.vue'
import RelatedThreadChip from './RelatedThreadChip.vue'
import RunnerMark from './RunnerMark.vue'
import StateMark from './StateMark.vue'
import ThreadComposer from './ThreadComposer.vue'
import ThreadReplyFooter from './ThreadReplyFooter.vue'
import ThreadToolGroup from './ThreadToolGroup.vue'

const {
  thread,
  focused,
  docked = false
} = defineProps<{ thread: MockThread; focused: boolean; docked?: boolean }>()
const emit = defineEmits<{ focusWindow: []; dragStart: [event: PointerEvent]; undock: [] }>()

const comments = useComments()
function openOriginComment() {
  if (thread.originComment?.id) void comments.focusThread(thread.originComment.id)
}
/** Another machine is running it now: you can watch, but not send until the run ends. */
const locked = computed(
  () =>
    !!thread.runner &&
    !thread.runner.mine &&
    (thread.state === 'active' || thread.state === 'awaitingInput')
)
const collapsed = computed(() => !docked && mockUI.collapsed.has(thread.id))
// Open while shown, on screen unless folded: how long the thread's CLI stays up (02 §2.2).
watch(
  collapsed,
  (folded) => {
    if (threadsLive) placeWindow(thread.id, { open: true, visible: !folded })
  },
  { immediate: true }
)
onUnmounted(() => {
  if (threadsLive) placeWindow(thread.id, { open: false, visible: false, focused: false })
})
function toggleCollapsed() {
  if (collapsed.value) mockUI.collapsed.delete(thread.id)
  else mockUI.collapsed.add(thread.id)
}
const store = useEditorStore()
/** Someone who only views the document reads its threads; its editors direct them (06 §2.0). */
const readsOnly = computed(() => threadsLive && !threadsRunIn(store))
/** On a device with no Companion to direct, as a phone, there is nowhere to write (fork). */
const standIn = computed(() => (threadsLive ? composerStandIn() : null))

/** Before its first message, the header's avatar chooses the agent the thread starts with. */
const choosesAgent = computed(() => threadsLive && !readsOnly.value && waitsForFirstMessage(thread))
const anchorLabel = computed(() => {
  // The graph is not reactive: a scene change, a rename among them, shows through its version.
  void store.state.sceneVersion
  if (thread.anchorNodeId) return store.graph.getNode(thread.anchorNodeId)?.name ?? '文書全体'
  return thread.anchor?.subject ?? '文書全体'
})
/** A monogram in the agent's colour: calmer than an icon, and tells agents apart at a glance. */
/** A reply with nothing in it yet is said above the composer, not drawn as an empty line. */
const shownLines = computed(() => thread.lines.filter((line) => !isEmptyReply(line)))
const progress = computed(() => threadProgress(thread))

/** How close to the end the conversation counts as read to the end, so it keeps following. */
const NEAR_END_PX = 80
const conversation = useTemplateRef<HTMLElement>('conversation')
/** Whether the person is at the end of the conversation, which then follows what comes. */
let atEnd = true
/** Until when the window's own smooth scroll is moving, whose steps say nothing of the person. */
let ownScrollUntil = 0
const OWN_SCROLL_MS = 600
function noteScroll() {
  const el = conversation.value
  if (!el || performance.now() < ownScrollUntil) return
  atEnd = el.scrollHeight - el.clientHeight - el.scrollTop < NEAR_END_PX
}
function toEnd(behavior: ScrollBehavior) {
  const el = conversation.value
  if (!el) return
  ownScrollUntil = performance.now() + OWN_SCROLL_MS
  el.scrollTo({ top: el.scrollHeight, behavior })
}
// The window opens at the end of the conversation.
onMounted(() => {
  void nextTick(() => {
    toEnd('auto')
  })
})
// A new line (one just sent, or a reply arriving) scrolls into view; a reply growing, as one
// another machine runs streams in, is followed while the person reads at the end.
watch(
  () =>
    [
      thread.lines.length,
      thread.lines.at(-1)?.text?.length ?? 0,
      thread.lines.at(-1)?.tools?.length ?? 0,
      progress.value?.text
    ] as const,
  async ([now], [before]) => {
    const added = now > before
    if (!added && !atEnd) return
    await nextTick()
    toEnd(added ? 'smooth' : 'auto')
    atEnd = true
  }
)

const agentColor = (name: string) => AGENTS[name]?.color ?? thread.agent.color

/** Whether a notification just pointed at this line (by its words), or at the permission box. */
function isFlashed(text: string | undefined) {
  const flash = mockUI.flash
  return !!flash && flash.threadId === thread.id && !!text && text.includes(flash.quote)
}
/** Brings the pointed line into view once, when it is drawn. */
let scrolledFor: object | null = null
function flashed(el: unknown, text: string | undefined) {
  if (!(el instanceof HTMLElement) || !isFlashed(text) || scrolledFor === mockUI.flash) return
  scrolledFor = mockUI.flash
  requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
}

// The permission box counts down to its deadline; the mock's boxes show a fixed number.
const now = useNow({ interval: 1000 })
const secondsLeft = computed(() => {
  const permission = thread.pendingPermission
  if (!permission?.deadline) return permission?.secondsLeft ?? 0
  return Math.max(0, Math.ceil((permission.deadline - now.value.getTime()) / 1000))
})
/** The box asks to download a browser to look at pages with, not about a tool. */
const installsBrowser = computed(() => thread.pendingPermission?.tool === BROWSER_INSTALL)
/** Answers the box: the Companion closes it once it has the answer. */
function answerPermission(behavior: 'allow' | 'deny', remember: 'once' | 'thread' = 'once') {
  if (threadsLive) void respondLive(thread, behavior, remember)
  else thread.pendingPermission = undefined
}

/** Pressing the header brings the window forward and starts moving it. */
function startDrag(event: PointerEvent) {
  emit('focusWindow')
  emit('dragStart', event)
}

/** Out of the dock, back where the window was. */
function undockAndOpen() {
  undockThread(thread.id)
  openThread(thread.id)
}
</script>

<template>
  <section
    :class="
      docked
        ? 'flex min-h-0 flex-1 flex-col overflow-hidden bg-panel text-xs text-surface'
        : 'flex w-96 flex-col overflow-hidden rounded-lg border border-border bg-panel text-xs text-surface shadow-2xl data-[focused]:ring-2 data-[focused]:ring-accent/60'
    "
    :data-focused="focused || undefined"
    :data-holds-thread="thread.id"
    @pointerdown="emit('focusWindow')"
  >
    <header
      v-if="!docked"
      class="flex cursor-move items-center gap-2 border-b border-border px-3 py-2"
      @pointerdown.stop="startDrag"
    >
      <AgentPickerMenu
        v-if="choosesAgent"
        :current="thread.agent.name"
        heading="このスレッドを始めるエージェント"
        @pick="(name) => chooseThreadAgent(thread, name)"
      >
        <IconButton
          label="担当のエージェントを選ぶ"
          menu
          size="sm"
          data-test-id="thread-agent-picker"
          @pointerdown.stop
        >
          <Avatar :name="thread.agent.name" :color="thread.agent.color" ai />
        </IconButton>
      </AgentPickerMenu>
      <Avatar v-else :name="thread.agent.name" :color="thread.agent.color" ai />
      <div class="min-w-0 flex-1">
        <div class="truncate font-semibold">{{ thread.title }}</div>
        <div class="truncate text-2xs text-muted">
          {{ thread.agent.name }} ·
          <span class="rounded border border-accent/40 bg-accent/10 px-1 text-primary">{{
            anchorLabel
          }}</span>
          <Tip v-if="thread.originComment" label="起点のコメントを開く"
            ><button
              type="button"
              class="inline-flex items-center gap-1 rounded hover:text-surface"
              @pointerdown.stop
              @click="openOriginComment"
            >
              · <icon-lucide-message-circle class="size-3 shrink-0" aria-hidden="true" />{{
                thread.originComment.text.replace(/@\w+/, '').trim()
              }}
            </button></Tip
          >
        </div>
      </div>
      <RunnerMark
        v-if="locked && thread.runner"
        :user="thread.runner.user"
        :quiet="thread.runner.health"
        :running="thread.state === 'active'"
      />
      <StateMark v-else :state="thread.state" />
      <Tip :label="collapsed ? '展開する' : '折りたたむ(ヘッダーだけ残す)'"
        ><button
          :aria-label="collapsed ? '展開する' : '折りたたむ(ヘッダーだけ残す)'"
          type="button"
          class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
          @pointerdown.stop
          @click="toggleCollapsed"
        >
          <icon-lucide-chevron-up v-if="collapsed" class="size-3.5" aria-hidden="true" />
          <icon-lucide-chevron-down v-else class="size-3.5" aria-hidden="true" /></button
      ></Tip>
      <Tip
        v-if="!readsOnly"
        :label="canArchive(thread) ? 'アーカイブ' : '実行中はアーカイブできません'"
        ><button
          :aria-label="canArchive(thread) ? 'アーカイブ' : '実行中はアーカイブできません'"
          type="button"
          class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="!canArchive(thread)"
          @pointerdown.stop
          @click="archiveWithUndo(thread)"
        >
          <icon-lucide-archive class="size-3.5" aria-hidden="true" /></button
      ></Tip>
      <Tip label="右パネルにドック"
        ><button
          aria-label="右パネルにドック"
          type="button"
          class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
          @pointerdown.stop
          @click="dockThread(thread.id)"
        >
          <icon-lucide-panel-right
            data-direction="physical"
            class="size-3.5"
            aria-hidden="true"
          /></button
      ></Tip>
      <Tip label="閉じる"
        ><button
          aria-label="閉じる"
          type="button"
          class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
          @pointerdown.stop
          @click="closeThread(thread.id)"
        >
          <icon-lucide-x class="size-3.5" aria-hidden="true" /></button
      ></Tip>
    </header>

    <template v-if="!collapsed">
      <!-- Started by another thread: that thread, one click away (the parent only for an orchestrator) -->
      <div
        v-if="thread.startedBy"
        class="flex items-center gap-1.5 border-b border-border px-3 py-1 text-2xs text-muted"
      >
        <span class="shrink-0">{{ thread.parent ? '親スレッド' : '起点' }}</span>
        <RelatedThreadChip :thread-id="thread.startedBy" :from-id="thread.id" compact />
      </div>
      <div
        v-if="docked"
        class="flex items-center gap-2 border-b border-border px-3 py-1.5 text-2xs text-muted"
      >
        <span
          class="min-w-0 truncate rounded border border-accent/40 bg-accent/10 px-1 text-primary"
          >{{ anchorLabel }}</span
        >
        <!-- The comment it started from: one mark, its words on hover -->
        <Tip
          v-if="thread.originComment"
          :label="`起点のコメントを開く: ${thread.originComment.author}「${thread.originComment.text.replace(/@\w+/, '').trim()}」`"
          ><button
            :aria-label="`起点のコメントを開く: ${thread.originComment.author}「${thread.originComment.text.replace(/@\w+/, '').trim()}」`"
            type="button"
            class="shrink-0 rounded p-0.5 hover:bg-hover hover:text-surface"
            @click="openOriginComment"
          >
            <icon-lucide-message-circle class="size-3" aria-hidden="true" /></button
        ></Tip>
        <span class="ms-auto shrink-0">{{ thread.agent.name }}</span>
        <RunnerMark
          v-if="locked && thread.runner"
          :user="thread.runner.user"
          :quiet="thread.runner.health"
          :running="thread.state === 'active'"
        />
        <Tip
          v-if="!readsOnly"
          :label="canArchive(thread) ? 'アーカイブ' : '実行中はアーカイブできません'"
          ><button
            :aria-label="canArchive(thread) ? 'アーカイブ' : '実行中はアーカイブできません'"
            type="button"
            class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="!canArchive(thread)"
            @click="archiveWithUndo(thread)"
          >
            <icon-lucide-archive class="size-3.5" aria-hidden="true" /></button
        ></Tip>
        <Tip label="ドックを解除して元の位置に戻す"
          ><button
            aria-label="ドックを解除して元の位置に戻す"
            type="button"
            class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
            @click="undockAndOpen"
          >
            <icon-lucide-picture-in-picture-2
              v-if="mockUI.undockMark === 'A'"
              class="size-3.5"
              aria-hidden="true"
            />
            <icon-lucide-square-arrow-out-up-right
              v-else-if="mockUI.undockMark === 'B'"
              class="size-3.5"
              aria-hidden="true"
            />
            <icon-lucide-panel-right-close
              v-else-if="mockUI.undockMark === 'C'"
              class="size-3.5"
              aria-hidden="true"
            />
            <icon-lucide-pin-off v-else class="size-3.5" aria-hidden="true" /></button
        ></Tip>
      </div>

      <p v-if="thread.lines.length === 0" class="px-3 pt-3 text-2xs text-muted">
        最初の指示を書くとエージェント {{ thread.agent.name }} が始めます。
      </p>
      <div
        ref="conversation"
        @scroll.passive="noteScroll"
        :class="
          docked
            ? 'min-h-0 flex-1 flex flex-col gap-3 overflow-auto p-3 select-text'
            : 'max-h-72 flex flex-col gap-3 overflow-auto p-3 select-text'
        "
      >
        <div
          v-for="(line, i) in shownLines"
          :key="i"
          :ref="(el) => flashed(el, line.text)"
          class="group/line -mx-1.5 flex gap-2 rounded-md px-1.5 transition-colors duration-700"
          :class="isFlashed(line.text) ? 'bg-accent/20 ring-1 ring-accent/60' : ''"
        >
          <CompactionMark v-if="line.compaction" :running="line.compaction === 'running'" />
          <Avatar
            v-else-if="line.role === 'assistant'"
            :name="line.author"
            :color="agentColor(line.author)"
            ai
          />
          <Avatar
            v-else-if="line.role === 'user'"
            :name="line.author"
            :ai="line.author in AGENTS"
            :color="agentColor(line.author)"
          />
          <span v-else class="size-5 shrink-0" />
          <div v-if="!line.compaction" class="min-w-0 flex-1 flex flex-col gap-1.5">
            <p v-if="line.role === 'system'" class="text-2xs text-muted">
              <MentionText :text="line.text ?? ''" />
            </p>
            <!-- Sent from another thread -->
            <div v-if="line.fromThread" class="flex items-center gap-1 text-2xs text-muted">
              <span class="flex items-center gap-1"
                ><icon-lucide-send class="size-3" aria-hidden="true" />届いた</span
              >
              <RelatedThreadChip :thread-id="line.fromThread" :from-id="thread.id" compact />
            </div>
            <!-- A reply is Markdown, rendered as it streams, as the built-in chat renders it -->
            <ChatMarkdown
              v-if="line.role === 'assistant' && line.text"
              :content="line.text"
              :mode="line.streaming ? 'streaming' : 'static'"
            />
            <p v-else-if="line.role !== 'system' && line.text" class="whitespace-pre-wrap">
              <MentionText :text="line.text" /><span
                v-if="line.streaming"
                class="ms-0.5 inline-block h-3 w-0.5 translate-y-0.5 animate-pulse bg-surface/70"
              />
            </p>
            <MessageContext
              v-if="line.role === 'user'"
              :attachments="line.attachments"
              :layers="line.layers"
              :comments="line.comments"
            />
            <ThreadToolGroup v-if="line.tools?.length" :tools="line.tools" />
            <!-- Each child thread this turn started, one click away -->
            <template v-for="tool in line.tools ?? []" :key="tool.childThreadId ?? tool.name">
              <RelatedThreadChip
                v-if="tool.childThreadId"
                :thread-id="tool.childThreadId"
                :from-id="thread.id"
              />
            </template>
            <ThreadReplyFooter
              v-if="line.role === 'assistant' && !line.streaming"
              :thread="thread"
              :line="line"
            />
          </div>
        </div>
      </div>

      <!-- Always in sight, wherever the conversation is scrolled: whether the agent is at work -->
      <div
        v-if="progress"
        class="flex items-center gap-1.5 border-t px-3 py-1.5"
        :class="
          progress.waits ? 'border-border text-muted' : 'border-accent/40 bg-accent/10 text-surface'
        "
        v-test-id="progress.thinks ? 'thread-reply-pending' : 'thread-progress'"
      >
        <icon-lucide-clock v-if="progress.waits" class="size-3.5 shrink-0" aria-hidden="true" />
        <icon-lucide-loader-circle
          v-else
          class="size-3.5 shrink-0 animate-spin text-primary"
          aria-hidden="true"
        />
        <span role="status">{{ progress.text }}</span>
        <span v-if="progress.since" class="ms-auto text-2xs text-muted tabular-nums">{{
          elapsedLabel(now.getTime() - progress.since)
        }}</span>
      </div>

      <div
        v-if="thread.pendingPermission && !locked"
        :ref="(el) => flashed(el, 'permission')"
        data-test-id="thread-permission"
        :class="isFlashed('permission') ? 'ring-2 ring-accent' : ''"
        class="mx-3 mb-3 rounded border border-warning-border bg-warning-bg p-2 text-2xs"
      >
        <div class="mb-1 font-semibold text-warning">
          {{
            installsBrowser
              ? 'ページを見るには、ブラウザが必要です'
              : `許可を求めています: ${thread.pendingPermission.tool}`
          }}
        </div>
        <p v-if="installsBrowser" class="text-surface">
          このパソコンに Chrome か Edge が見つかりません。ページを見る専用のブラウザ(約
          200MB)をダウンロードします。一度だけで済みます。
        </p>
        <pre v-else class="overflow-auto rounded bg-black/30 p-1 text-[0.65rem] text-surface/80">{{
          thread.pendingPermission.code
        }}</pre>
        <div class="mt-2 flex items-center gap-2">
          <button
            v-if="installsBrowser"
            type="button"
            class="rounded bg-accent px-2 py-1 text-white"
            data-test-id="permission-install-browser"
            @click="answerPermission('allow')"
          >
            ダウンロード
          </button>
          <Tip v-else label="許可"
            ><button
              aria-label="許可"
              type="button"
              class="rounded bg-accent p-1 text-white"
              data-test-id="permission-allow"
              @click="answerPermission('allow')"
            >
              <icon-lucide-check class="size-3.5" aria-hidden="true" /></button
          ></Tip>
          <Tip v-if="!installsBrowser" label="このスレッドでは以後許可"
            ><button
              aria-label="このスレッドでは以後許可"
              type="button"
              class="rounded bg-hover p-1"
              data-test-id="permission-allow-thread"
              @click="answerPermission('allow', 'thread')"
            >
              <icon-lucide-check-check class="size-3.5" aria-hidden="true" /></button
          ></Tip>
          <Tip label="拒否"
            ><button
              aria-label="拒否"
              type="button"
              class="rounded bg-hover p-1"
              data-test-id="permission-deny"
              @click="answerPermission('deny')"
            >
              <icon-lucide-x class="size-3.5" aria-hidden="true" /></button
          ></Tip>
          <span class="ms-auto text-muted">{{ secondsLeft }} 秒で自動拒否</span>
        </div>
      </div>

      <ThreadComposer
        v-if="!readsOnly && !standIn"
        :thread="thread"
        :locked="!!locked"
        :compact="docked"
      />
      <p
        v-else-if="!readsOnly"
        v-show="standIn?.note"
        data-test-id="thread-no-companion"
        class="border-t border-border px-3 py-2 text-2xs text-muted"
      >
        {{ standIn?.note }}
      </p>
      <p
        v-else
        data-test-id="thread-reads-only"
        class="flex items-center gap-1.5 border-t border-border px-3 py-2 text-2xs text-muted"
      >
        <icon-lucide-eye class="size-3.5 shrink-0" aria-hidden="true" />
        閲覧のみ。指示できるのは、この文書を編集できる人です
      </p>
    </template>
  </section>
</template>
