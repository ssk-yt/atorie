<script setup lang="ts">
import { onClickOutside, useEventListener } from '@vueuse/core'
import { computed, markRaw, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'

import { colorToHex } from '@open-pencil/scene-graph/color'
import { useOverlayOpen } from '@open-pencil/vue/lifecycle/overlays'

import { useCollabIdentity } from '@/app/collab/identity'
import { useCollab } from '@/app/collab/use'
import { useComments } from '@/app/comments/use'
import { useEditorStore } from '@/app/editor/active-store'
import { threadsLive } from '@/app/threads/enabled'
import { sendBlockedReason } from '@/app/threads/live/availability'
import { placeWindow, typingLive } from '@/app/threads/live/hints'
import { interruptLive } from '@/app/threads/live/interrupt'
import {
  chooseLiveSetting,
  liveModels,
  liveSession,
  menuModels,
  modelLabel
} from '@/app/threads/live/session'
import { stopThread } from '@/app/threads/live/takeback'
import { liveMe } from '@/app/threads/live/undo'
import { agentDef, EFFORTS, MODELS, runtimeOf } from '@/app/threads/mock/agents'
import {
  AGENT_ROLES,
  mentionQuery,
  mentionTargets,
  splitMentions,
  type MentionMember,
  suggestMentions,
  type MentionTarget
} from '@/app/threads/mock/mentions'
import { refuseAsLocked, send } from '@/app/threads/mock/rewind'
import {
  mockUI,
  type MockCommentRef,
  type MockDraft,
  type MockLayerRef,
  type MockThread
} from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

import Avatar from './Avatar.vue'
import MessageContext from './MessageContext.vue'
import RunnerMark from './RunnerMark.vue'
import ThreadTakeover from './ThreadTakeover.vue'

/**
 * The input row of a thread: text, attachments, and the session's model, effort and permission
 * mode, with the context window's fill shown as a ring the way Claude Code shows it.
 */
/** `compact`: in a narrow place (the right panel), model, effort and mode share one button. */
const {
  thread,
  locked = false,
  compact = false
} = defineProps<{ thread: MockThread; locked?: boolean; compact?: boolean }>()

// The models and effort levels come from the CLI the thread's agent runs on: live, what this
// machine's Claude Code offers; in the mock, a fixed list.
const runtime = computed(() => runtimeOf(thread.agent.name))
const MODELS_FOR = computed(() =>
  threadsLive
    ? menuModels(session.value.model).map((model) => ({ id: model.id, label: model.label }))
    : MODELS[runtime.value].map((name) => ({ id: name, label: name }))
)
const EFFORTS_FOR = computed(() => {
  if (!threadsLive) return EFFORTS[runtime.value]
  const model = liveModels().find(
    (option) => option.id === session.value.model || option.aliases.includes(session.value.model)
  )
  return (model?.efforts ?? EFFORTS.claude.map((effort) => effort.value)).map((effort) => ({
    value: effort,
    label: effort
  }))
})
/** The chosen model's name: live models are chosen by ID. */
const shownModel = computed(() =>
  threadsLive ? modelLabel(session.value.model) : session.value.model
)
/** Whether a menu row is the chosen model (live, the thread may name it by an alias). */
function isChosenModel(id: string) {
  return threadsLive
    ? modelLabel(session.value.model) === modelLabel(id)
    : session.value.model === id
}
const MODES = [
  { value: 'auto', label: 'Auto', hint: '設計ツールは自動許可、それ以外は確認' },
  { value: 'ask', label: 'Ask', hint: '編集のたびに確認' },
  { value: 'plan', label: 'Plan', hint: '計画だけ立てて編集しない' }
] as const

const def = agentDef(thread.agent.name)
// The mock keeps its choices here; live ones go with the thread's next message.
const mockSession = reactive({
  model: thread.session?.model ?? def?.model ?? MODELS[runtimeOf(thread.agent.name)][0],
  effort: (thread.session?.effort ?? def?.effort ?? 'medium') as string,
  mode: thread.session?.mode ?? 'auto'
})
const session = computed(() => (threadsLive ? liveSession(thread) : mockSession))
const openMenu = ref<'model' | 'effort' | 'mode' | 'all' | null>(null)
const menus = useTemplateRef<HTMLElement>('menus')
onClickOutside(menus, () => {
  openMenu.value = null
})
// Open, it has the keys: Escape closes it rather than stop the thread or clear the selection.
useOverlayOpen(() => openMenu.value !== null)
useEventListener('keydown', (event) => {
  if (event.key === 'Escape') openMenu.value = null
})
const showContext = ref(false)

// `@` offers agents and members, `#` offers comments; Tab or Enter picks, arrows move, Esc closes.
const store = useEditorStore()
const comments = useComments()
const input = useTemplateRef<HTMLTextAreaElement>('input')
// A thread just started: its input takes the focus, wherever it opened (floating or docked).
watch(
  () => mockUI.focusComposer,
  async (id) => {
    if (id !== thread.id) return
    await nextTick()
    // Wait for the window's opening motion to place it, then focus.
    setTimeout(() => {
      if (mockUI.focusComposer !== thread.id || !input.value?.isConnected) return
      input.value.focus()
      mockUI.focusComposer = null
    }, FOCUS_AFTER_OPEN_MS)
  },
  { immediate: true }
)
const backdrop = useTemplateRef<HTMLElement>('backdrop')
const picker = useTemplateRef<HTMLInputElement>('picker')

// The draft lives per thread, so an undone message can be put back here from outside.
const empty = (): MockDraft => ({ text: '', attachments: [], comments: [], excludedLayers: [] })
const draft = computed<MockDraft>(() => ({ ...empty(), ...mockUI.drafts.get(thread.id) }))
function update(patch: Partial<MockDraft>) {
  mockUI.drafts.set(thread.id, { ...draft.value, ...patch })
}
const text = computed({
  get: () => draft.value.text,
  set: (value: string) => update({ text: value })
})

/** The selected layers go with the message, unless taken out with ×. */
const layers = computed<MockLayerRef[]>(() =>
  [...store.state.selectedIds]
    .filter((id) => !draft.value.excludedLayers.includes(id))
    .map((id) => ({ id, name: store.graph.getNode(id)?.name ?? '' }))
    .filter((ref) => ref.name)
)
// A new selection brings every layer back in.
watch(
  () => [...store.state.selectedIds].join(','),
  () => {
    if (draft.value.excludedLayers.length) update({ excludedLayers: [] })
  }
)

/** The same file dropped again: same name, size, and time. */
const sameFile = (a: File, b: File | undefined) =>
  !!b && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified

/** `name`, or `name-2`, `name-3`… before its extension, so no two attachments share one. */
function freeName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  const dot = name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  let n = 2
  while (taken.has(`${stem}-${n}${ext}`)) n++
  return `${stem}-${n}${ext}`
}

function addFiles(list: FileList | File[] | null | undefined) {
  const files = [...(list ?? [])]
  if (!files.length) return
  // Every pasted screenshot is called image.png: each takes a name of its own, since a file goes
  // into the agent's folder by its name. Only the very same file, dropped again, is left out.
  const attachments = [...draft.value.attachments]
  const taken = new Set(attachments.map((a) => a.name))
  for (const file of files) {
    if (attachments.some((a) => sameFile(file, a.file))) continue
    const image = file.type.startsWith('image/')
    const name = freeName(file.name || (image ? 'image.png' : 'file'), taken)
    taken.add(name)
    // The file is kept raw: a reactive proxy of a File cannot be read.
    attachments.push(
      image
        ? { name, kind: 'image', url: URL.createObjectURL(file), file: markRaw(file) }
        : { name, kind: 'file', file: markRaw(file) }
    )
  }
  update({ attachments })
}
function onPaste(event: ClipboardEvent) {
  if (event.clipboardData?.files.length) {
    event.preventDefault()
    addFiles(event.clipboardData.files)
  }
}
const dragging = ref(false)
/**
 * While an input method is composing (Japanese before it is confirmed), the text is not in the
 * model yet, so the coloured copy behind cannot show it: show the input's own text instead.
 */
const composing = ref(false)
function onDrop(event: DragEvent) {
  dragging.value = false
  if (event.dataTransfer?.files.length) addFiles(event.dataTransfer.files)
}

const identity = useCollabIdentity()
// Live, the people are you and whoever is in the document's room with you.
const collab = useCollab()
/** Who this person is in the document's threads: their Cloud account there, else their name here. */
const myName = computed(() => liveMe())
const liveMembers = computed<MentionMember[]>(() => [
  { name: myName.value, color: colorToHex(identity.color), you: true },
  ...collab.remotePeers.value.map((peer) => ({
    name: peer.name,
    color: colorToHex(peer.color),
    you: false
  }))
])
/** The window's opening motion is this long; the composer takes focus once it has landed. */
const FOCUS_AFTER_OPEN_MS = 60
const refused = computed(() =>
  mockUI.lockRefused?.threadId === thread.id ? mockUI.lockRefused : null
)
/** The composer took or lost the focus: the thread's CLI stays up while it has it (02 §2.2). */
function placeFocus(focused: boolean) {
  if (threadsLive) placeWindow(thread.id, { focused })
}

/** A choice from the model, effort, or mode menu; `close` closes the menu after it. */
function choose(key: 'model' | 'effort' | 'mode', value: string, close = true) {
  if (threadsLive) chooseLiveSetting(thread, key, value)
  else if (key === 'mode') {
    if (value === 'auto' || value === 'ask' || value === 'plan') mockSession.mode = value
  } else mockSession[key] = value
  if (close) openMenu.value = null
}

/** Files picked with +: added, and the input cleared so the same file can be picked again. */
function onFilesPicked(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return
  addFiles(event.target.files)
  event.target.value = ''
}

/** My own run is going: an empty composer offers to stop it instead of sending. */
const canStop = computed(
  () =>
    threadsLive &&
    // Waiting in line here, or running here (a run waiting on a permission box is still running).
    (!!thread.waiting ||
      ((thread.state === 'active' || thread.state === 'awaitingInput') && !!thread.runner?.mine)) &&
    !text.value.trim() &&
    draft.value.attachments.length === 0
)
function stop() {
  void interruptLive(thread)
}

/** Why this machine cannot send now: no Companion, another version, no Claude Code, no editing. */
const blocked = computed(() => (threadsLive ? sendBlockedReason(store) : null))
/** The machine running it went silent long enough to go on here instead (05 §9.3). */
const takeable = computed(() => threadsLive && locked && thread.runner?.health === 'silent')
/** Taken over: what waits in the composer goes, once the window knows the lock is here. */
function sendAfterTakeover() {
  void nextTick(submit)
}

function submit() {
  if (!text.value.trim() && !draft.value.attachments.length) return
  // The message stays in the composer until it can go.
  if (blocked.value) return
  if (locked) {
    // Nothing is lost: the message stays in the composer, to send once the run ends.
    refuseAsLocked(thread.id)
    return
  }
  send(thread, threadsLive ? myName.value : 'sskyt', layers.value)
}

const caret = ref(0)
const highlighted = ref(0)
const dismissedAt = ref<number | null>(null)
const targets = computed(() =>
  threadsLive ? mentionTargets(store, liveMembers.value) : mentionTargets(store)
)
const query = computed(() => mentionQuery(text.value, caret.value))

/** A comment as `#` offers it: its pin's layer, its writer, and its words without link syntax. */
type CommentOption = MockCommentRef & { layer: string }
const plain = (body: string) => body.replace(/\[(@[^\]]+)\]\([^)]*\)/g, '$1')
const commentOptions = computed<CommentOption[]>(() =>
  comments.threads.value
    .filter((c) => !c.deleted && !c.resolved)
    .map((c) => ({ id: c.id, author: c.author, text: plain(c.text), layer: c.nodeName ?? '文書' }))
)

type Suggestion =
  | { kind: 'person'; target: MentionTarget }
  | { kind: 'comment'; comment: CommentOption }
const suggestions = computed<Suggestion[]>(() => {
  const q = query.value
  if (!q || dismissedAt.value === q.start) return []
  if (q.sigil === '#') {
    const needle = q.query.toLowerCase()
    return commentOptions.value
      .filter((c) => !draft.value.comments.some((d) => d.id === c.id))
      .filter((c) => `${c.author} ${c.text} ${c.layer}`.toLowerCase().includes(needle))
      .slice(0, 8)
      .map((comment) => ({ kind: 'comment', comment }))
  }
  return suggestMentions(targets.value, q.query).map((target) => ({ kind: 'person', target }))
})
const segments = computed(() => splitMentions(text.value, targets.value))
watch(
  () => query.value?.query,
  () => (highlighted.value = 0)
)

const KIND_LABEL = { agent: 'エージェント', member: 'メンバー', layer: 'レイヤー' } as const
const KIND_HINT = { agent: '依頼する', member: '通知する', layer: '' } as const

function followCaret() {
  caret.value = input.value?.selectionStart ?? text.value.length
  if (threadsLive && text.value) typingLive(thread)
  if (dismissedAt.value !== null && query.value?.start !== dismissedAt.value)
    dismissedAt.value = null
}

function syncScroll() {
  if (backdrop.value && input.value) backdrop.value.scrollTop = input.value.scrollTop
}
// The words being composed reach the layer behind only once confirmed. The input has scrolled to
// them by then and says so no more, so the layer follows it when its words are in.
watch([text, composing], syncScroll, { flush: 'post' })

/** Picks a suggestion: a person goes into the text, a comment above it (its `#query` leaves). */
function pick(choice: Suggestion) {
  const q = query.value
  if (!q) return
  const before = text.value.slice(0, q.start)
  const after = text.value.slice(caret.value).replace(/^\S*/, '').replace(/^ /, '')
  const insert = choice.kind === 'person' ? `@${choice.target.name} ` : ''
  if (choice.kind === 'comment') {
    const { id, author, text: body } = choice.comment
    update({ comments: [...draft.value.comments, { id, author, text: body }] })
  }
  text.value = before + insert + after
  const at = before.length + insert.length
  caret.value = at
  void nextTick(() => {
    input.value?.focus()
    input.value?.setSelectionRange(at, at)
  })
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  const count = suggestions.value.length
  if (count === 0) {
    // Escape stops what is going, or takes back a message sent by mistake; an open menu first.
    if (event.key === 'Escape' && !openMenu.value && threadsLive && stopThread(thread)) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    // Enter sends, Shift+Enter starts a new line, as in the comment box.
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    highlighted.value = (highlighted.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
  } else if (event.key === 'Tab' || event.key === 'Enter') {
    const target = suggestions.value[highlighted.value]
    if (target) pick(target)
  } else if (event.key === 'Escape') {
    dismissedAt.value = query.value?.start ?? null
  } else {
    return
  }
  event.preventDefault()
  event.stopPropagation()
}

function memberColor(target: MentionTarget) {
  return target.kind === 'member' ? target.color : undefined
}

const used = computed(() => thread.session?.contextUsed ?? 0)
const total = computed(() => thread.session?.contextTotal ?? 200_000)
const percent = computed(() => Math.min(100, Math.round((used.value / total.value) * 100)))
const RING = 2 * Math.PI * 7
const dash = computed(() => `${(percent.value / 100) * RING} ${RING}`)
function shortCount(n: number) {
  return n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}m`
    : `${Math.round(n / 1000)}k`
}
</script>

<template>
  <footer
    class="relative border-t border-border p-2 text-xs data-[dragging]:bg-accent/10"
    :data-dragging="dragging || undefined"
    @dragover.prevent="dragging = true"
    @dragleave="dragging = false"
    @drop.prevent="onDrop"
  >
    <!-- What `@` (people) or `#` (comments) offers, just above the input -->
    <ul
      v-if="suggestions.length"
      role="listbox"
      class="absolute inset-x-2 bottom-full z-20 mb-1 max-h-64 overflow-auto rounded-md border border-border bg-panel py-1 shadow-xl"
    >
      <template
        v-for="(choice, i) in suggestions"
        :key="
          choice.kind === 'person' ? choice.target.kind + choice.target.name : choice.comment.id
        "
      >
        <li
          v-if="
            choice.kind === 'person' &&
            (i === 0 ||
              (suggestions[i - 1].kind === 'person' &&
                (suggestions[i - 1] as { target: MentionTarget }).target.kind !==
                  choice.target.kind))
          "
          class="px-2 pt-1.5 pb-0.5 text-[0.6rem] font-semibold tracking-wide text-muted"
        >
          {{ KIND_LABEL[choice.target.kind]
          }}<span class="ms-1 font-normal">· {{ KIND_HINT[choice.target.kind] }}</span>
        </li>
        <li
          v-else-if="choice.kind === 'comment' && i === 0"
          class="px-2 pt-1.5 pb-0.5 text-[0.6rem] font-semibold tracking-wide text-muted"
        >
          コメント<span class="ms-1 font-normal">· 入力欄の上に付ける</span>
        </li>
        <li
          role="option"
          :aria-selected="i === highlighted"
          class="mx-1 flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 data-[on]:bg-accent/25"
          :data-on="i === highlighted || undefined"
          @mousedown.prevent="pick(choice)"
          @mouseenter="highlighted = i"
        >
          <template v-if="choice.kind === 'person'">
            <Avatar
              v-if="choice.target.kind === 'agent'"
              :name="choice.target.name"
              :color="choice.target.agent.color"
              ai
              size="sm"
            />
            <span
              v-else
              class="flex size-4 items-center justify-center rounded-full text-[0.55rem] font-semibold text-white"
              :style="{ background: memberColor(choice.target) }"
              >{{ choice.target.name.slice(0, 1).toUpperCase() }}</span
            >
            <span class="text-surface">{{ choice.target.name }}</span>
            <span v-if="choice.target.kind === 'agent'" class="truncate text-muted">{{
              AGENT_ROLES[choice.target.name]
            }}</span>
            <span
              v-else-if="choice.target.kind === 'member' && choice.target.you"
              class="text-muted"
              >あなた</span
            >
          </template>
          <template v-else>
            <icon-lucide-message-circle class="size-4 shrink-0 text-muted" aria-hidden="true" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-surface">{{ choice.comment.text }}</span>
              <span class="block truncate text-2xs text-muted"
                >{{ choice.comment.author }} · {{ choice.comment.layer }}</span
              >
            </span>
          </template>
          <kbd
            v-if="i === highlighted"
            class="ms-auto shrink-0 rounded border border-border px-1 text-[0.6rem] text-muted"
            >Tab</kbd
          >
        </li>
      </template>
    </ul>

    <!-- Everything but mentions goes above the input: images, files, the selection, comments -->
    <MessageContext
      class="mb-1.5"
      :attachments="draft.attachments"
      :layers="layers"
      :comments="draft.comments"
      removable
      @remove-attachment="
        (name) => update({ attachments: draft.attachments.filter((a) => a.name !== name) })
      "
      @remove-layer="(id) => update({ excludedLayers: [...draft.excludedLayers, id] })"
      @remove-comment="(id) => update({ comments: draft.comments.filter((c) => c.id !== id) })"
    />
    <input ref="picker" type="file" multiple class="hidden" @change="onFilesPicked" />

    <!-- Sent while another machine runs it: a pill over the conversation, light so it stands out -->
    <Transition
      enter-from-class="opacity-0 translate-y-2 scale-90"
      leave-to-class="opacity-0"
      enter-active-class="transition duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
      leave-active-class="transition duration-300"
    >
      <div
        v-if="refused"
        :key="refused.at"
        role="status"
        class="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-surface py-1 ps-1 pe-3 text-2xs font-medium whitespace-nowrap text-panel shadow-[0_6px_24px_rgb(0_0_0/0.5)]"
      >
        <RunnerMark
          :user="thread.runner?.user ?? ''"
          :quiet="thread.runner?.health"
          running
          inverted
        />
        別のマシンのエージェントが実行中
      </div>
    </Transition>

    <ThreadTakeover v-if="takeable" :thread="thread" :taken="sendAfterTakeover" />

    <!-- Mentions are drawn behind the input, which shows only its caret over them. Both keep room
         for the scrollbar, so their lines break at the same place. -->
    <div class="relative rounded-lg bg-input">
      <div
        ref="backdrop"
        aria-hidden="true"
        class="pointer-events-none absolute inset-0 overflow-hidden rounded-lg [scrollbar-gutter:stable] border border-transparent px-2 py-1.5 text-xs break-words whitespace-pre-wrap text-surface"
        :class="composing ? 'invisible' : ''"
      >
        <template v-for="(segment, i) in segments" :key="i">
          <span
            v-if="'target' in segment"
            class="rounded-sm font-medium"
            :class="
              segment.target.kind === 'layer'
                ? 'bg-hover'
                : segment.target.kind === 'member'
                  ? 'bg-accent/25 text-primary'
                  : ''
            "
            :style="
              segment.target.kind === 'agent'
                ? { background: `${segment.target.agent.color}55` }
                : {}
            "
            >{{ segment.text }}</span
          >
          <template v-else>{{ segment.text }}</template>
        </template>
        <span>&#8203;</span>
      </div>
      <textarea
        ref="input"
        v-model="text"
        class="relative block min-h-10 w-full resize-none rounded-lg [scrollbar-gutter:stable] border border-border bg-transparent px-2 py-1.5 text-xs break-words caret-surface outline-none placeholder:text-muted focus:border-panel-focus"
        :class="composing ? 'text-surface' : 'text-transparent'"
        rows="2"
        :placeholder="'指示を入力(@ でエージェント・メンバー、# でコメント、/ でコマンド)'"
        @input="followCaret"
        @click="followCaret"
        @keyup="followCaret"
        @keydown="onKeydown"
        @scroll="syncScroll"
        @paste="onPaste"
        @focus="placeFocus(true)"
        @blur="placeFocus(false)"
        @compositionstart="composing = true"
        @compositionend="composing = false"
      />
    </div>

    <div ref="menus" class="mt-1 flex items-center gap-0.5 text-2xs whitespace-nowrap text-muted">
      <!-- Attach -->
      <Tip label="ファイルを添付(ドロップや貼り付けでも付けられます)"
        ><button
          aria-label="ファイルを添付(ドロップや貼り付けでも付けられます)"
          type="button"
          class="rounded p-1 hover:bg-hover hover:text-surface"
          @click="picker?.click()"
        >
          <icon-lucide-plus class="size-3.5" aria-hidden="true" /></button
      ></Tip>

      <!-- Narrow (docked): the three in one button, opening one menu -->
      <div v-if="compact" class="min-w-0 flex-1">
        <Tip label="モデル · Effort · 権限モード"
          ><button
            type="button"
            class="flex max-w-full items-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-surface"
            @click="openMenu = openMenu === 'all' ? null : 'all'"
          >
            <span class="truncate"
              >{{ shownModel }} · {{ session.effort }} ·
              {{ MODES.find((m) => m.value === session.mode)?.label }}</span
            >
          </button></Tip
        >
        <div
          v-if="openMenu === 'all'"
          class="absolute inset-x-2 bottom-full z-10 mb-1 rounded-md border border-border bg-panel py-1 shadow-xl"
        >
          <div class="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-[0.6rem] text-muted">
            <icon-lucide-asterisk class="size-3" aria-hidden="true" />モデル
          </div>
          <button
            v-for="m in MODELS_FOR"
            :key="m.id"
            type="button"
            class="flex w-full items-center gap-2 px-2 py-1 text-start text-surface hover:bg-hover"
            @click="choose('model', m.id, false)"
          >
            <icon-lucide-check
              class="size-3"
              :class="isChosenModel(m.id) ? '' : 'invisible'"
              aria-hidden="true"
            />{{ m.label }}
          </button>
          <div
            class="mt-1 flex items-center gap-1.5 border-t border-border px-2 pt-1.5 pb-0.5 text-[0.6rem] text-muted"
          >
            <icon-lucide-brain class="size-3" aria-hidden="true" />Effort
          </div>
          <div class="flex px-2 py-1">
            <button
              v-for="e in EFFORTS_FOR"
              :key="e.value"
              type="button"
              class="flex-1 basis-0 border border-border py-0.5 text-center text-[0.6rem] text-muted first:rounded-s last:rounded-e hover:text-surface data-[on]:bg-accent data-[on]:text-white"
              :data-on="session.effort === e.value || undefined"
              @click="choose('effort', e.value, false)"
            >
              {{ e.label }}
            </button>
          </div>
          <div
            class="mt-1 flex items-center gap-1.5 border-t border-border px-2 pt-1.5 pb-0.5 text-[0.6rem] text-muted"
          >
            <icon-lucide-shield-check class="size-3" aria-hidden="true" />権限モード
          </div>
          <button
            v-for="m in MODES"
            :key="m.value"
            type="button"
            class="flex w-full items-start gap-2 px-2 py-1 text-start hover:bg-hover"
            @click="choose('mode', m.value, false)"
          >
            <icon-lucide-check
              class="mt-0.5 size-3 shrink-0"
              :class="session.mode === m.value ? '' : 'invisible'"
              aria-hidden="true"
            />
            <span
              ><span class="text-surface">{{ m.label }}</span
              ><br /><span class="text-muted">{{ m.hint }}</span></span
            >
          </button>
        </div>
      </div>
      <template v-else>
        <!-- Model -->
        <div class="relative">
          <Tip label="モデル"
            ><button
              type="button"
              class="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-surface"
              @click="openMenu = openMenu === 'model' ? null : 'model'"
            >
              <icon-lucide-asterisk class="size-3.5" aria-hidden="true" />
              <span>{{ shownModel }}</span>
              <icon-lucide-chevron-down class="size-3" aria-hidden="true" /></button
          ></Tip>
          <ul
            v-if="openMenu === 'model'"
            class="absolute bottom-full inset-s-0 z-10 mb-1 w-36 rounded-md border border-border bg-panel py-1 shadow-xl"
          >
            <li v-for="m in MODELS_FOR" :key="m.id">
              <button
                type="button"
                class="flex w-full items-center gap-2 px-2 py-1 text-start hover:bg-hover"
                @click="choose('model', m.id)"
              >
                <icon-lucide-check
                  class="size-3"
                  :class="isChosenModel(m.id) ? '' : 'invisible'"
                  aria-hidden="true"
                />{{ m.label }}
              </button>
            </li>
          </ul>
        </div>

        <!-- Effort -->
        <div class="relative">
          <Tip label="Effort(思考の深さ)"
            ><button
              type="button"
              class="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-surface"
              @click="openMenu = openMenu === 'effort' ? null : 'effort'"
            >
              <icon-lucide-brain class="size-3.5" aria-hidden="true" />
              <span>{{ session.effort }}</span>
              <icon-lucide-chevron-down class="size-3" aria-hidden="true" /></button
          ></Tip>
          <ul
            v-if="openMenu === 'effort'"
            class="absolute bottom-full inset-s-0 z-10 mb-1 w-28 rounded-md border border-border bg-panel py-1 shadow-xl"
          >
            <li v-for="e in EFFORTS_FOR" :key="e.value">
              <button
                type="button"
                class="flex w-full items-center gap-2 px-2 py-1 text-start hover:bg-hover"
                @click="choose('effort', e.value)"
              >
                <icon-lucide-check
                  class="size-3"
                  :class="session.effort === e.value ? '' : 'invisible'"
                  aria-hidden="true"
                />{{ e.label }}
              </button>
            </li>
          </ul>
        </div>

        <!-- Permission mode -->
        <div class="relative">
          <Tip label="権限モード"
            ><button
              type="button"
              class="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-hover hover:text-surface"
              @click="openMenu = openMenu === 'mode' ? null : 'mode'"
            >
              <icon-lucide-shield-check class="size-3.5" aria-hidden="true" />
              <span>{{ MODES.find((m) => m.value === session.mode)?.label }}</span>
              <icon-lucide-chevron-down class="size-3" aria-hidden="true" /></button
          ></Tip>
          <ul
            v-if="openMenu === 'mode'"
            class="absolute bottom-full inset-s-0 z-10 mb-1 w-56 rounded-md border border-border bg-panel py-1 shadow-xl"
          >
            <li v-for="m in MODES" :key="m.value">
              <button
                type="button"
                class="flex w-full items-start gap-2 px-2 py-1 text-start hover:bg-hover"
                @click="choose('mode', m.value)"
              >
                <icon-lucide-check
                  class="mt-0.5 size-3 shrink-0"
                  :class="session.mode === m.value ? '' : 'invisible'"
                  aria-hidden="true"
                />
                <span
                  ><span class="text-surface">{{ m.label }}</span
                  ><br /><span class="text-muted">{{ m.hint }}</span></span
                >
              </button>
            </li>
          </ul>
        </div>
      </template>
      <span v-if="!compact" class="flex-1" />

      <!-- Context window ring -->
      <div class="relative" @pointerenter="showContext = true" @pointerleave="showContext = false">
        <!-- No tooltip: hovering opens the fuller popover below -->
        <button
          type="button"
          class="flex items-center rounded p-1 hover:bg-hover"
          :aria-label="`コンテキストウィンドウ ${percent}% 使用`"
          data-test-id="context-ring"
        >
          <svg viewBox="0 0 18 18" class="size-4 -rotate-90">
            <circle
              cx="9"
              cy="9"
              r="7"
              fill="none"
              stroke="currentColor"
              stroke-opacity="0.25"
              stroke-width="2"
            />
            <circle
              cx="9"
              cy="9"
              r="7"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              :stroke-dasharray="dash"
              :class="percent > 85 ? 'text-error' : percent > 60 ? 'text-warning' : 'text-surface'"
            />
          </svg>
        </button>
        <div
          v-if="showContext"
          class="absolute inset-e-0 bottom-full z-10 mb-1 w-52 rounded-md border border-border bg-panel p-3 text-xs shadow-xl"
        >
          <div class="font-semibold text-surface">コンテキストウィンドウ</div>
          <div class="mt-1 text-surface">{{ percent }}% 使用</div>
          <div class="text-muted">{{ shortCount(used) }} / {{ shortCount(total) }} トークン</div>
          <div class="mt-1 text-muted">
            セッションコスト: {{ thread.session?.sessionCost ?? thread.usage.cost }}
          </div>
        </div>
      </div>

      <!-- Stop: my own run is going and there is nothing to add to it (05 §5.6) -->
      <Tip v-if="canStop" label="止める"
        ><button
          aria-label="止める"
          type="button"
          class="rounded-full bg-accent p-1.5 text-white"
          @click="stop"
        >
          <icon-lucide-square class="size-3.5 fill-current" aria-hidden="true" /></button
      ></Tip>
      <!-- Send -->
      <!-- Dimmed when this machine cannot run it now; the hover says why (03 §2.1) -->
      <Tip v-else :label="blocked ?? '送信'"
        ><button
          aria-label="送信"
          type="button"
          class="rounded-full bg-accent p-1.5 text-white disabled:opacity-40 aria-disabled:opacity-40"
          :disabled="!text.trim() && !draft.attachments.length"
          :aria-disabled="!!blocked || undefined"
          data-test-id="thread-send"
          @click="submit"
        >
          <icon-lucide-arrow-up class="size-3.5" aria-hidden="true" /></button
      ></Tip>
    </div>
  </footer>
</template>
