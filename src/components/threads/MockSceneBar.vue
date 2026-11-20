<script setup lang="ts">
import { onMounted, watch } from 'vue'

import {
  commentTimestamp,
  createCommentReply,
  createCommentThread,
  replyToCommentThread
} from '@open-pencil/scene-graph/comments'

import { propertiesTab } from '@/app/ai/chat/panel'
import { mentionLink } from '@/app/comments/mentions/links'
import { useComments } from '@/app/comments/use'
import { useEditorStore } from '@/app/editor/active-store'
import { anim, boardSectionId, seedBoard, stopAll } from '@/app/threads/mock/anim'
import { playRemoteRun, REMOTE_THREAD, stopRemoteRun } from '@/app/threads/mock/remote-run'
import { forgetUndo } from '@/app/threads/mock/rewind'
import { ROUND_CRITIC, ROUND_DESIGNER, seedRoundTrip } from '@/app/threads/mock/roundtrip'
import {
  dockThread,
  dockThreadAt,
  mockUI,
  openThread,
  resetHistThread,
  resolveAnchorId,
  scene,
  threadById
} from '@/app/threads/mock/store'
import Tip from '@/components/ui/overlay/Tip.vue'

const store = useEditorStore()
const comments = useComments()

/** The demo document ships without comments; give Hero the one the mock threads talk about. */
function seedComment() {
  const heroId = resolveAnchorId(store, { section: '1 · Hello', subject: 'Hero' })
  if (!heroId) return
  if (comments.threads.value.some((thread) => thread.nodeId === heroId && !thread.deleted)) {
    linkSeededComment(heroId)
    return
  }
  const pageId = store.state.currentPageId
  const at = (nodeId: string, dx: number, dy: number) => {
    const b = store.graph.getAbsoluteBounds(nodeId)
    return { x: b.x + dx, y: b.y + dy }
  }
  const hero = store.graph.getNode(heroId)
  // Mentions are written as the composer sends them: links to the account.
  const designer = mentionLink({ id: 'agent-designer', name: 'designer', image: null })
  const you = mentionLink({ id: 'member-sskyt', name: 'sskyt', image: null })
  const sskyt = { name: 'sskyt', color: { r: 0.88, g: 0.11, b: 0.28, a: 1 } }
  const mika = { name: 'mika', color: { r: 0.92, g: 0.35, b: 0.05, a: 1 } }
  const ren = { name: 'ren', color: { r: 0.03, g: 0.57, b: 0.7, a: 1 } }
  const write = (
    options: Parameters<typeof createCommentThread>[1],
    replies: [typeof ren, string][] = []
  ) => {
    let thread = createCommentThread(store.graph, options)
    for (const [author, text] of replies)
      thread = replyToCommentThread(thread, createCommentReply(author, text, commentTimestamp()))
    comments.seedMockThread(thread)
  }
  const now = commentTimestamp()
  write({
    pageId,
    at: at(heroId, 48, 48),
    node: hero,
    author: sskyt,
    text: `余白が詰まりすぎ ${designer}`,
    now
  })
  // One on empty canvas, pinned to no layer: a document-wide request, which ren answered.
  const b = store.graph.getAbsoluteBounds(heroId)
  write(
    {
      pageId,
      at: { x: b.x + b.width + 1400, y: b.y },
      author: sskyt,
      text: `全体にもう少し暗いトーンで ${designer}`,
      now
    },
    [[ren, 'トーン、これくらいで良さそう']]
  )
  // mika asks you about the cards in Players.
  const playersId = resolveAnchorId(store, { section: '2 · Slots', subject: 'Players' })
  if (playersId) {
    write({
      pageId,
      at: at(playersId, 60, 40),
      node: store.graph.getNode(playersId),
      author: mika,
      text: `${you} この 3 枚のカード、間隔をそろえたい`,
      now
    })
  }
}

// The comment list updates after the document write lands, so link whenever it changes.
watch(
  () => comments.threads.value,
  () => {
    const heroId = resolveAnchorId(store, { section: '1 · Hello', subject: 'Hero' })
    if (heroId) linkSeededComment(heroId)
  },
  { deep: false }
)

/** The mock thread "余白の調整" started from that comment: remember the link both ways. */
function linkSeededComment(heroId: string) {
  const comment = comments.threads.value.find(
    (thread) => thread.nodeId === heroId && !thread.deleted
  )
  const origin = threadById('t_a1')
  if (comment && origin?.originComment) {
    origin.originComment.id = comment.id
    mockUI.commentThreads.set(comment.id, ['t_a1'])
  }
  const point = comments.threads.value.find(
    (thread) => !thread.nodeId && !thread.deleted && thread.text.includes('暗いトーン')
  )
  const pointOrigin = threadById('t_p1')
  if (point && pointOrigin?.originComment) {
    pointOrigin.originComment.id = point.id
    mockUI.commentThreads.set(point.id, ['t_p1'])
  }
}
/** How long the demo takes to fit its first chapter after loading, so a scene from the URL is not undone. */
const REAIM_MS = 3000
/** How often to look again whether the demo document has loaded its layers. */
const DOCUMENT_POLL_MS = 250

const SCENES = [
  { n: 1, label: '全景', title: 'バッジ、作業中の点線、左パネル' },
  { n: 2, label: '一覧', title: 'バッジを押したスレッド一覧' },
  { n: 3, label: 'ウィンドウ', title: '浮動ウィンドウと許可ダイアログ' },
  { n: 4, label: '往復', title: 'designer と critic がスレッド同士で直接 3 往復する' },
  {
    n: 5,
    label: 'アニメーション',
    title: '20 個のアニメーションの格子。選ぶとコンソール、右上で再生/停止'
  },
  {
    n: 6,
    label: '戻す',
    title: '最後のやり取りを取り消すと、会話と文書が戻り、送った内容が入力欄に戻る'
  },
  {
    n: 7,
    label: '共同編集',
    title: 'mika のマシンで実行中のスレッド。送ると断られ、終わると自分のマシンで送れる'
  },
  { n: 8, label: '多数', title: '16 本のスレッドが付いたレイヤー(急ぐ順、検索)' },
  { n: 9, label: '引き', title: 'ズーム 25% まで引いた状態(縮む・たたむ設定の確認用)' },
  {
    n: 10,
    label: 'ドック済み',
    title:
      '2 本を右パネルにドックした状態から始める(タブ切替、上下へドラッグで分割、外へドラッグで浮動)'
  }
]

function reveal(threadId: string) {
  const thread = threadById(threadId)
  const nodeId = thread ? resolveAnchorId(store, thread.anchor) : null
  if (nodeId) {
    store.select([nodeId])
    // Leave room to the right of the layer for the thread list or window beside it.
    const b = store.graph.getAbsoluteBounds(nodeId)
    store.zoomToBounds(b.x - 80, b.y - 80, b.x + b.width + 900, b.y + b.height + 80, { maxZoom: 1 })
  }
  return nodeId
}

/** Scene 4: designer's window floating beside the layer, and critic's thread docked. */
function showRoundTrip() {
  seedRoundTrip()
  const designer = threadById(ROUND_DESIGNER)
  const nodeId = designer ? resolveAnchorId(store, designer.anchor) : null
  if (!nodeId) return
  store.select([nodeId])
  const b = store.graph.getAbsoluteBounds(nodeId)
  store.zoomToBounds(b.x - 40, b.y - 120, b.x + b.width + 600, b.y + b.height + 260, {
    maxZoom: 0.8
  })
  openThread(ROUND_DESIGNER)
  dockThread(ROUND_CRITIC)
}

function go(n: number) {
  scene.value = n
  mockUI.openWindows.clear()
  mockUI.listFor = null
  mockUI.focused = null
  mockUI.dock.panes = [{ tabs: [], active: null }]
  if (propertiesTab.value === 'ai' || propertiesTab.value === 'anim') propertiesTab.value = 'design'
  stopAll()
  stopRemoteRun()
  anim.floats.clear()
  anim.dock.panes = [{ tabs: [], active: null }]
  switch (n) {
    case 1:
      reveal('t_a1')
      break
    case 2:
      mockUI.listFor = reveal('t_a1')
      break
    case 3:
      reveal('t_a1')
      openThread('t_a1')
      break
    case 4:
      showRoundTrip()
      break
    case 5: {
      // The board an agent made when asked for twenty animations: all stopped until played.
      const board = boardSectionId(store)
      if (board) {
        store.select([])
        const b = store.graph.getAbsoluteBounds(board)
        store.zoomToBounds(b.x - 40, b.y - 40, b.x + b.width + 40, b.y + b.height + 40, {
          maxZoom: 1
        })
      }
      break
    }
    case 6: {
      // Fresh each time: nothing undone yet.
      resetHistThread()
      mockUI.drafts.delete('t_hist')
      forgetUndo('t_hist')
      // Players is wide: show its right part and the window beside it, at a readable zoom.
      const nodeId = reveal('t_hist')
      if (nodeId) {
        const b = store.graph.getAbsoluteBounds(nodeId)
        store.zoomToBounds(
          b.x + b.width - 420,
          b.y - 80,
          b.x + b.width + 560,
          b.y + b.height + 160,
          { maxZoom: 1 }
        )
      }
      openThread('t_hist')
      break
    }
    case 7:
      // mika's machine is running it; a message is ready to send, to see how it is refused.
      playRemoteRun()
      mockUI.drafts.set(REMOTE_THREAD, {
        text: 'Secondary は薄い塗りにして',
        attachments: [],
        comments: [],
        excludedLayers: []
      })
      reveal(REMOTE_THREAD)
      openThread(REMOTE_THREAD)
      break
    case 8:
      mockUI.listFor = reveal('t_m1')
      break
    case 10:
      reveal('t_a1')
      dockThread('t_a2')
      dockThread('t_a1')
      break
    case 9: {
      const nodeId = reveal('t_a1')
      openThread('t_a2')
      openThread('t_hist')
      // Pull back far enough that the overlays cross the threshold and shrink with the canvas.
      if (nodeId) {
        const b = store.graph.getAbsoluteBounds(nodeId)
        store.zoomToBounds(b.x - 600, b.y - 600, b.x + b.width + 1800, b.y + b.height + 1200, {
          maxZoom: 1
        })
      }
      break
    }
  }
  location.hash = String(n)
}

onMounted(() => {
  const n = Number(location.hash.slice(1))
  // The demo document is still loading when this mounts: wait until its layers resolve.
  let tries = 0
  const tick = () => {
    const ready = resolveAnchorId(store, { section: '1 · Hello', subject: 'Hero' })
    if (!ready && tries++ < 40) {
      setTimeout(tick, DOCUMENT_POLL_MS)
      return
    }
    seedComment()
    seedBoard(store)
    go(n >= 1 && n <= 10 ? n : 1)
    // The demo fits its first chapter once it has laid out, after this: aim the camera again.
    setTimeout(() => go(scene.value), REAIM_MS)
  }
  setTimeout(tick, DOCUMENT_POLL_MS)
})
</script>

<template>
  <div
    class="pointer-events-auto absolute top-2 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-1 text-2xs text-surface"
    data-canvas-obstacle
  >
    <div
      class="flex items-center gap-1 rounded-full border border-border bg-panel/95 px-2 py-1 shadow-lg backdrop-blur"
    >
      <Tip v-for="s in SCENES" :key="s.n" :label="s.title"
        ><button
          type="button"
          class="rounded-full px-2 py-0.5 whitespace-nowrap hover:bg-hover data-[on]:bg-accent data-[on]:text-white"
          :data-on="scene === s.n || undefined"
          @click="go(s.n)"
        >
          {{ s.n }} {{ s.label }}
        </button></Tip
      >
    </div>
    <div
      class="flex items-center gap-1 rounded-full border border-border bg-panel/95 px-2 py-1 shadow-lg backdrop-blur"
    >
      <Tip label="個人設定: ズーム 60% 未満でウィンドウと一覧をキャンバスと一緒に縮める"
        ><button
          type="button"
          class="rounded-full px-2 py-0.5 whitespace-nowrap hover:bg-hover data-[on]:bg-hover data-[on]:text-surface"
          :data-on="mockUI.scaleBelowZoom > 0 || undefined"
          @click="mockUI.scaleBelowZoom = mockUI.scaleBelowZoom > 0 ? 0 : 0.6"
        >
          縮む {{ mockUI.scaleBelowZoom > 0 ? 'ON' : 'OFF' }}
        </button></Tip
      >
      <template v-if="scene === 9">
        <Tip
          label="個人設定: ズーム 35% 未満では、ウィンドウを原寸の 1 行の札にたたむ。札を押すとそこへ寄って開く"
          ><button
            type="button"
            class="rounded-full px-2 py-0.5 whitespace-nowrap hover:bg-hover data-[on]:bg-hover data-[on]:text-surface"
            :data-on="mockUI.foldBelowZoom > 0 || undefined"
            @click="mockUI.foldBelowZoom = mockUI.foldBelowZoom > 0 ? 0 : 0.35"
          >
            たたむ {{ mockUI.foldBelowZoom > 0 ? 'ON' : 'OFF' }}
          </button></Tip
        >
      </template>
      <template v-if="scene === 10">
        <Tip label="もう 1 本を下の段にドックして、上下に分割した状態にする"
          ><button
            type="button"
            class="rounded-full px-2 py-0.5 whitespace-nowrap hover:bg-hover"
            @click="dockThreadAt('t_hist', 'bottom')"
          >
            上下に分割
          </button></Tip
        >
      </template>
      <template v-if="scene === 7">
        <Tip label="mika のランを最初から"
          ><button
            aria-label="mika のランを最初から"
            type="button"
            class="rounded-full p-1 hover:bg-hover"
            @click="go(7)"
          >
            <icon-lucide-rotate-ccw class="size-3" aria-hidden="true" /></button
        ></Tip>
      </template>
    </div>
  </div>
</template>
