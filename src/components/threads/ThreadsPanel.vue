<script setup lang="ts">
import { computed, reactive, ref } from 'vue'

import { useEditorStore } from '@/app/editor/active-store'
import { toast } from '@/app/shell/ui'
import { directsAgents } from '@/app/threads/companion/runtime'
import { threadsLive } from '@/app/threads/enabled'
import { showThreadInIsle, visitThreadIsle } from '@/app/threads/isles'
import { threadsRunIn } from '@/app/threads/live/access'
import { editAgentHere } from '@/app/threads/live/agents'
import { interruptAllLive } from '@/app/threads/live/interrupt'
import { startThreadsForOpenComments } from '@/app/threads/live/mentions'
import { liveRoom, useLiveThreads } from '@/app/threads/live/session'
import { liveMe } from '@/app/threads/live/undo'
import { agentDefs, editAgent, threadConfig } from '@/app/threads/mock/agents'
import { archiveWithUndo, restoreArchived } from '@/app/threads/mock/archive'
import { flyToBounds } from '@/app/threads/mock/camera'
import { searchHits } from '@/app/threads/mock/order'
import {
  canArchive,
  childrenOf,
  flashLine,
  MOCK_THREADS,
  mockUI,
  newThread,
  dockedThreadIds,
  openThread,
  showThread,
  threadAnchorId,
  threadAnchorIds,
  roots,
  SCHEDULER,
  type MockLine,
  type MockThread
} from '@/app/threads/mock/store'
import IconButton from '@/components/ui/button/IconButton.vue'
import AppConfirmationDialog from '@/components/ui/dialog/AppConfirmationDialog.vue'
import AppInput from '@/components/ui/input/AppInput.vue'
import Tip from '@/components/ui/overlay/Tip.vue'

import AgentHoverCard from './AgentHoverCard.vue'
import Avatar from './Avatar.vue'
import CompanionStatusPanel from './CompanionStatusPanel.vue'
import RunnerMark from './RunnerMark.vue'
import SearchSnippet from './SearchSnippet.vue'
import StateMark from './StateMark.vue'

const store = useEditorStore()
/** Someone who only views the document reads its threads; its editors direct them (06 §2.0). */
const readsOnly = computed(() => threadsLive && !threadsRunIn(store))
/** Starts threads: an editor, on a device with a Companion to run them (fork). */
const startsThreads = computed(() => !readsOnly.value && (!threadsLive || directsAgents()))
// Outside the mock, the list follows the open document's threads and the Companion.
if (threadsLive) useLiveThreads()

const providers = computed(() => SCHEDULER.providers.filter((p) => p.installed))

/** Search over title, agent, anchor and status; a parent shows when one of its children matches. */
const query = ref('')
/** Running on someone else's machine now: shown by their avatar instead of the state mark. */
const runsElsewhere = (thread: MockThread) =>
  !!thread.runner && !thread.runner.mine && thread.state === 'active'
function anchorName(thread: MockThread) {
  return (
    thread.anchor?.subject ??
    (thread.anchorNodeId ? store.graph.getNode(thread.anchorNodeId)?.name : '文書') ??
    ''
  )
}
const needle = computed(() => query.value.trim().toLowerCase())
/** The messages a search hit, newest first. */
function hits(thread: MockThread): MockLine[] {
  return searchHits(thread, needle.value)
}
function metaMatches(thread: MockThread) {
  const q = needle.value
  return [thread.title, thread.agent.name, anchorName(thread), thread.stateDetail].some((field) =>
    field.toLowerCase().includes(q)
  )
}
function matches(thread: MockThread) {
  if (!needle.value) return true
  return metaMatches(thread) || hits(thread).length > 0
}

/** Opens the thread and lights up the message the search hit. */
function openHit(thread: MockThread, line: MockLine) {
  open(thread)
  if (!line.text) return
  flashLine(thread.id, line.text)
}
/** The archive view lists put-away threads instead, with a way to restore each. */
const showArchived = ref(false)
const kids = (id: string) => childrenOf(id, showArchived.value)
const shownRoots = computed(() =>
  roots(showArchived.value).filter((t) => matches(t) || kids(t.id).some(matches))
)

function restore(thread: MockThread) {
  restoreArchived([thread.id, ...childrenOf(thread.id, true).map((t) => t.id)])
}
function shownChildren(id: string) {
  const parent = MOCK_THREADS.find((t) => t.id === id)
  // A parent that matches itself shows all its children; otherwise only the matching ones.
  return parent && matches(parent) ? kids(id) : kids(id).filter(matches)
}

/** Orchestrators whose children are shown; folded by default, since there may be many. */
const expanded = reactive(new Set<string>())
function toggleChildren(id: string) {
  if (expanded.has(id)) expanded.delete(id)
  else expanded.add(id)
}
function doneCount(id: string) {
  return kids(id).filter((child) => child.state === 'complete').length
}

/** Threads whose anchor is selected light up, so the list and the canvas point at each other. */
const highlighted = computed(() => {
  void store.state.sceneVersion
  const ids = new Set<string>()
  for (const thread of roots()) {
    const nodeId = threadAnchorId(store, thread)
    if (nodeId && store.state.selectedIds.has(nodeId)) ids.add(thread.id)
  }
  return ids
})

/** `+`: a thread beside the selected layer, or docked on the document when nothing is selected. */
/** The agent under the pointer, and where its card goes: above the avatar, held while moving onto it. */
const hovered = ref<{ name: string; at: { left: number; bottom: number } } | null>(null)
const CARD_DELAY_MS = 250
const CARD_LINGER_MS = 150
let cardTimer: ReturnType<typeof setTimeout> | undefined
function hoverAgent(name: string, event: PointerEvent) {
  clearTimeout(cardTimer)
  const r = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const at = {
    left: Math.min(r.left, window.innerWidth - 272),
    bottom: window.innerHeight - r.top + 6
  }
  cardTimer = setTimeout(() => (hovered.value = { name, at }), hovered.value ? 0 : CARD_DELAY_MS)
}
function keepCard() {
  clearTimeout(cardTimer)
}
function leaveAgent() {
  clearTimeout(cardTimer)
  cardTimer = setTimeout(() => (hovered.value = null), CARD_LINGER_MS)
}
function startWith(name: string) {
  hovered.value = null
  start(name)
}

function startThread() {
  start(threadConfig.defaultAgent)
}

/** Every open comment without a thread gets one with the default agent (FR-D06). */
const startingForComments = ref(false)

/** Stopping every run of this machine asks first: what they were doing stops half way. */
const confirmingStopAll = ref(false)
const stoppingAll = ref(false)

async function stopAll() {
  stoppingAll.value = true
  try {
    const stopped = await interruptAllLive()
    toast.info(
      stopped > 0 ? `${stopped} 本のスレッドを止めました` : '動いているスレッドはありませんでした'
    )
  } catch (error) {
    console.warn('[threads] could not stop the runs:', error)
    toast.error('スレッドを止められませんでした。Companion が動いているか確かめてください')
  } finally {
    stoppingAll.value = false
  }
}
async function startForOpenComments() {
  if (!threadsLive || startingForComments.value) return
  startingForComments.value = true
  try {
    const started = await startThreadsForOpenComments(store, liveMe())
    toast.info(
      started > 0
        ? `未解決のコメント ${started} 件にスレッドを始めました`
        : 'スレッドを始める未解決のコメントはありません'
    )
  } finally {
    startingForComments.value = false
  }
}

/**
 * A new thread with `agent`, always as a floating window: beside the selected layer (the camera
 * glides there), or in the middle of the view when nothing is selected. Its input takes the focus.
 */
function start(agent: string) {
  const selected = [...store.state.selectedIds][0] ?? null
  const name = selected ? (store.graph.getNode(selected)?.name ?? null) : null
  const thread = newThread(selected, name, agent)
  query.value = ''
  if (selected) {
    openThread(thread.id)
    const b = store.graph.getAbsoluteBounds(selected)
    void flyToBounds(store, b.x - 80, b.y - 80, b.x + b.width + 900, b.y + b.height + 80, {
      maxZoom: 1
    })
  } else {
    openThread(thread.id)
    // Far out, as on the map, it would open as a tag with nowhere to write.
    mockUI.reveal = thread.id
  }
  mockUI.focusComposer = thread.id
}

/**
 * Shows a thread where it stands: the view flies to its layer, or glides to its window, which
 * keeps its place on the canvas (fork: one with no layer was pulled to the middle of the view);
 * in its isle, or on the map when it belongs to none;
 * either way it ends readable, never a folded tag, and a docked one shows as its pane's tab.
 */
async function open(thread: MockThread) {
  const nodeId = threadAnchorId(store, thread)
  if (!nodeId) return showThreadInIsle(store, thread)
  await visitThreadIsle(store, thread)
  if (dockedThreadIds().includes(thread.id)) showThread(thread.id)
  else openThread(thread.id)
  store.select(threadAnchorIds(store, thread))
  const b = store.graph.getAbsoluteBounds(nodeId)
  await flyToBounds(store, b.x - 80, b.y - 80, b.x + b.width + 900, b.y + b.height + 80, {
    maxZoom: 1
  })
  // A large layer leaves the view far out.
  mockUI.reveal = thread.id
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col text-xs">
    <CompanionStatusPanel v-if="threadsLive && !readsOnly" class="border-b border-border" />
    <p
      v-if="readsOnly"
      data-test-id="threads-reads-only"
      class="flex items-center gap-1.5 border-b border-border px-3 py-2 text-2xs text-muted"
    >
      <icon-lucide-eye class="size-3.5 shrink-0" aria-hidden="true" />
      閲覧のみ。指示できるのは、この文書を編集できる人です
    </p>
    <!-- Runs, then each installed agent's usage limits as bars: grey, warning only near the limit -->
    <div
      v-if="!readsOnly"
      class="flex flex-col gap-2 border-b border-border px-3 py-2 text-2xs text-muted"
    >
      <div class="flex items-center gap-1">
        <Tip label="同時に動いているスレッドと上限"
          ><div class="flex flex-1 justify-between">
            <span>実行中</span>
            <span class="tabular-nums text-surface"
              >{{ SCHEDULER.running }} / {{ SCHEDULER.ceiling }}</span
            >
          </div></Tip
        >
        <!-- Fork: stops every run of this machine at once -->
        <IconButton
          v-if="threadsLive"
          class="size-5"
          label="動いているエージェントを全部止める"
          :disabled="SCHEDULER.running === 0 || stoppingAll"
          data-test-id="threads-stop-all"
          @click="confirmingStopAll = true"
        >
          <icon-lucide-square class="size-3" aria-hidden="true" />
        </IconButton>
      </div>
      <div v-for="provider in providers" :key="provider.id" class="flex flex-col gap-1">
        <div class="text-[0.6rem] font-semibold tracking-wide">{{ provider.name }}</div>
        <Tip
          v-for="limit in provider.limits"
          :key="limit.label"
          :label="`${provider.name} の ${limit.label}の利用枠。${limit.resetsIn}で回復`"
          ><div>
            <div class="mb-0.5 flex justify-between gap-2">
              <span>{{ limit.label }}</span>
              <span
                class="truncate tabular-nums"
                :class="limit.used >= 90 ? 'text-warning' : 'text-surface'"
                >{{ limit.used }}% · {{ limit.resetsIn }}</span
              >
            </div>
            <div class="h-1 overflow-hidden rounded-full bg-hover">
              <div
                class="h-full rounded-full"
                :class="limit.used >= 90 ? 'bg-warning' : 'bg-muted'"
                :style="{ width: `${limit.used}%` }"
              />
            </div></div
        ></Tip>
      </div>
    </div>

    <div class="flex items-center gap-2 border-b border-border px-3 py-2">
      <!-- The same search field as the comments list -->
      <AppInput
        v-model="query"
        size="sm"
        class="min-w-0 flex-1"
        aria-label="スレッドを検索"
        placeholder="検索"
        @keydown.escape="query = ''"
      >
        <template #leading><icon-lucide-search class="size-3.5" /></template>
        <!-- Our own clear button, quiet like the rest of the field, instead of the browser's -->
        <template v-if="query" #trailing>
          <Tip label="検索を消す"
            ><button
              aria-label="検索を消す"
              type="button"
              class="rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
              @click="query = ''"
            >
              <icon-lucide-x class="size-3" aria-hidden="true" /></button
          ></Tip>
        </template>
      </AppInput>
      <Tip :label="showArchived ? 'スレッドに戻る' : 'アーカイブ済みのスレッド'"
        ><button
          :aria-label="showArchived ? 'スレッドに戻る' : 'アーカイブ済みのスレッド'"
          type="button"
          class="shrink-0 rounded p-1 text-muted hover:bg-hover hover:text-surface data-[on]:bg-hover data-[on]:text-surface"
          :data-on="showArchived || undefined"
          @click="showArchived = !showArchived"
        >
          <icon-lucide-archive class="size-3.5" aria-hidden="true" /></button
      ></Tip>
      <Tip v-if="startsThreads" label="未解決コメントを全部スレッド化"
        ><button
          aria-label="未解決コメントを全部スレッド化"
          type="button"
          data-test-id="threads-start-for-comments"
          class="shrink-0 rounded p-1 text-muted hover:bg-hover hover:text-surface"
          :disabled="startingForComments"
          @click="startForOpenComments"
        >
          <icon-lucide-play class="size-3.5" aria-hidden="true" /></button
      ></Tip>
      <Tip
        v-if="startsThreads"
        label="新しいスレッド(選択中のレイヤーの横に開く。選択がなければ画面の中央に)"
        ><button
          aria-label="新しいスレッド(選択中のレイヤーの横に開く。選択がなければ画面の中央に)"
          type="button"
          class="shrink-0 rounded p-1 text-muted hover:bg-hover hover:text-surface"
          @click="startThread"
        >
          <icon-lucide-plus class="size-3.5" aria-hidden="true" /></button
      ></Tip>
    </div>

    <ul class="min-h-0 flex-1 overflow-auto">
      <li v-if="query && shownRoots.length === 0" class="px-3 py-6 text-center text-muted">
        「{{ query }}」に合うスレッドはありません
      </li>
      <li
        v-else-if="showArchived && shownRoots.length === 0"
        class="px-3 py-8 text-center text-muted"
      >
        <icon-lucide-archive class="mx-auto mb-1.5 size-5" aria-hidden="true" />
        アーカイブしたスレッドはありません
      </li>
      <template v-for="thread in shownRoots" :key="thread.id">
        <li
          class="group/row cursor-pointer border-b border-border/60 px-3 py-2 hover:bg-hover data-[highlight]:bg-panel-selected-muted data-[focused]:bg-panel-selected-muted"
          :data-highlight="highlighted.has(thread.id) || undefined"
          :data-focused="mockUI.focused === thread.id || undefined"
          :data-holds-thread="thread.id"
          :data-dim="thread.state === 'pending' || undefined"
          @click="open(thread)"
        >
          <div class="flex items-center gap-2">
            <Tip
              v-if="kids(thread.id).length"
              :label="expanded.has(thread.id) ? '立てたスレッドを隠す' : '立てたスレッドを表示'"
              ><button
                :aria-label="
                  expanded.has(thread.id) ? '立てたスレッドを隠す' : '立てたスレッドを表示'
                "
                type="button"
                class="-ms-1.5 rounded p-0.5 text-muted hover:bg-hover hover:text-surface"
                :aria-expanded="expanded.has(thread.id)"
                @click.stop="toggleChildren(thread.id)"
              >
                <icon-lucide-chevron-right
                  class="size-3 transition-transform rtl:-rotate-180"
                  :class="expanded.has(thread.id) ? 'rotate-90 rtl:-rotate-90' : ''"
                  data-direction="reading"
                  aria-hidden="true"
                /></button
            ></Tip>
            <Avatar :name="thread.agent.name" :color="thread.agent.color" ai size="sm" />
            <span class="flex-1 truncate text-surface"
              >{{ thread.title }}
              <span class="text-muted"
                >·
                {{
                  thread.anchor?.subject ??
                  (thread.anchorNodeId ? store.graph.getNode(thread.anchorNodeId)?.name : '文書')
                }}</span
              ></span
            >
            <!-- Put away, or bring back in the archive view; shown on hover -->
            <template v-if="readsOnly" />
            <Tip v-else-if="showArchived" label="元に戻す"
              ><button
                aria-label="元に戻す"
                type="button"
                class="shrink-0 rounded p-0.5 text-muted hover:bg-panel hover:text-surface"
                @click.stop="restore(thread)"
              >
                <icon-lucide-archive-restore class="size-3.5" aria-hidden="true" /></button
            ></Tip>
            <template v-else>
              <Tip :label="canArchive(thread) ? 'アーカイブ' : '実行中はアーカイブできません'"
                ><button
                  :aria-label="canArchive(thread) ? 'アーカイブ' : '実行中はアーカイブできません'"
                  type="button"
                  class="hidden shrink-0 rounded p-0.5 text-muted group-hover/row:block hover:bg-panel hover:text-surface disabled:cursor-not-allowed disabled:opacity-40"
                  :disabled="!canArchive(thread)"
                  @click.stop="archiveWithUndo(thread)"
                >
                  <icon-lucide-archive class="size-3.5" aria-hidden="true" /></button
              ></Tip>
              <RunnerMark
                v-if="runsElsewhere(thread)"
                :class="canArchive(thread) ? 'group-hover/row:hidden' : ''"
                :user="thread.runner?.user ?? ''"
                :quiet="thread.runner?.health"
                running
              />
              <StateMark
                v-else
                :class="canArchive(thread) ? 'group-hover/row:hidden' : ''"
                :state="thread.state"
              />
            </template>
          </div>
          <!-- While a message matches, the second line becomes a glimpse of it -->
          <Tip v-if="hits(thread).length" label="このメッセージを開く"
            ><button
              type="button"
              class="ms-6 flex w-[calc(100%-1.5rem)] items-center gap-1 text-start"
              @click.stop="openHit(thread, hits(thread)[0])"
            >
              <SearchSnippet
                class="min-w-0 flex-1"
                :text="hits(thread)[0].text ?? ''"
                :query="query"
                :author="hits(thread)[0].author"
              />
              <span v-if="hits(thread).length > 1" class="shrink-0 text-2xs text-muted"
                >+{{ hits(thread).length - 1 }}</span
              >
            </button></Tip
          >
          <div v-else class="ms-6 flex items-center gap-1.5 truncate text-2xs text-muted">
            <span class="truncate">{{ thread.agent.name }} · {{ thread.stateDetail }}</span>
            <!-- Folded: how many it started and how many are done -->
            <Tip
              v-if="kids(thread.id).length && !expanded.has(thread.id) && !query"
              :label="`立てたスレッド ${kids(thread.id).length} 本のうち ${doneCount(thread.id)} 本が完了`"
              ><span class="ms-auto shrink-0 rounded bg-hover px-1 tabular-nums">
                {{ doneCount(thread.id) }}/{{ kids(thread.id).length }}
              </span></Tip
            >
          </div>
          <ul
            v-if="kids(thread.id).length && (expanded.has(thread.id) || query)"
            class="ms-6 mt-1 border-s border-border ps-2"
          >
            <li
              v-for="child in shownChildren(thread.id)"
              :key="child.id"
              class="flex items-center gap-2 py-1 hover:text-surface"
              @click.stop="open(child)"
            >
              <Avatar :name="child.agent.name" :color="child.agent.color" ai size="sm" />
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ child.title }}</span>
                <SearchSnippet
                  v-if="hits(child).length"
                  :text="hits(child)[0].text ?? ''"
                  :query="query"
                  :author="hits(child)[0].author"
                />
              </span>
              <RunnerMark
                v-if="runsElsewhere(child)"
                :user="child.runner?.user ?? ''"
                :quiet="child.runner?.health"
                running
              />
              <StateMark v-else :state="child.state" />
            </li>
          </ul>
        </li>
      </template>
    </ul>

    <!-- The roster: each agent's monogram; hovering one shows what it is, with a way to edit it -->
    <div class="flex items-center gap-1 border-t border-border px-3 py-2 text-2xs text-muted">
      <Tip label="Agents"
        ><button
          aria-label="Agents"
          type="button"
          class="shrink-0 rounded p-0.5 hover:bg-hover hover:text-surface"
          @click="readsOnly || editAgent(agentDefs[0]?.name ?? null)"
        >
          <icon-lucide-users class="size-3.5" aria-hidden="true" /></button
      ></Tip>
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        <button
          v-for="def in agentDefs"
          :key="def.name"
          type="button"
          :aria-label="def.name"
          class="rounded p-0.5 hover:bg-hover"
          @pointerenter="hoverAgent(def.name, $event)"
          @pointerleave="leaveAgent"
          @click="readsOnly || editAgentHere(threadsLive ? liveRoom() : null, def.name)"
        >
          <Avatar :name="def.name" :color="def.color" ai />
        </button>
      </div>
      <Tip v-if="!readsOnly" label="エージェントを追加"
        ><button
          aria-label="エージェントを追加"
          type="button"
          class="shrink-0 rounded p-0.5 hover:bg-hover hover:text-surface"
          @click="editAgent(null)"
        >
          <icon-lucide-plus class="size-3.5" aria-hidden="true" /></button
      ></Tip>
    </div>
    <AgentHoverCard
      v-if="hovered"
      :name="hovered.name"
      :at="hovered.at"
      @enter="keepCard"
      @leave="leaveAgent"
      @start="startWith"
    />
    <AppConfirmationDialog
      v-model:open="confirmingStopAll"
      heading="動いているエージェントを全部止めますか"
      description="このマシンで動いているスレッドと、順番待ちのスレッドを止めます。続きの指示も取り消します。ほかの人のマシンで動いているものは止まりません"
      cancel-label="キャンセル"
      confirm-label="全部止める"
      tone="danger"
      @confirm="stopAll"
    />
  </div>
</template>
