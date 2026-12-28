/**
 * Animation layers in the threads mock: a board of code layers an agent made, each stopped until
 * someone plays it, with the settings every animation shares (the editor's own) and the ones the
 * agent wrote for that animation alone. Values change the running animation directly; nothing
 * is rebuilt and no agent is asked.
 */
import { computed, reactive } from 'vue'

import type { Vector } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/active-store'

import { AGENTS, MOCK_THREADS, type DockState, type MockThread } from './store'

/** The animation dock's tab for a multiple selection; every other tab is one animation's node ID. */
export const MULTI_TAB = '@multi'

export type AnimParam =
  | {
      key: string
      label: string
      type: 'range'
      min: number
      max: number
      step: number
      unit: string
      value: number
    }
  | {
      key: string
      label: string
      type: 'select'
      options: string[]
      /** What each option reads as, when it is not the option itself. */
      labels?: Record<string, string>
      value: string
    }
  | { key: string; label: string; type: 'toggle'; value: boolean }
  | { key: string; label: string; type: 'color'; value: string }
  /** A number without a range, typed rather than slid (a code layer's, docs/04 §3.5). */
  | { key: string; label: string; type: 'number'; step: number; unit: string; value: number }
  | { key: string; label: string; type: 'text'; value: string }

/** What every animation has, whoever made it. */
export interface AnimCommon {
  speed: number
  loop: boolean
  hoverPlay: boolean
  delay: number
}

export interface AnimLayer {
  nodeId: string
  name: string
  kind: string
  color: string
  params: AnimParam[]
  common: AnimCommon
  playing: boolean
  /** Bumped on play so the animation starts from its beginning. */
  run: number
  /** The child thread whose agent made it, under the board's orchestrating thread. */
  threadId: string
  /** A code layer of the document (`src/app/code-layers/board.ts`), not one of the mock's. */
  source?: 'code'
}

const ms = (value: number, max = 3000): AnimParam => ({
  key: 'duration',
  label: '長さ',
  type: 'range',
  min: 100,
  max,
  step: 50,
  unit: 'ms',
  value
})
const ease = (value = 'ease-in-out'): AnimParam => ({
  key: 'easing',
  label: 'イージング',
  type: 'select',
  options: ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'cubic-bezier(.34,1.56,.64,1)'],
  value
})

/** The board's twenty: a kind, its color, and the items its agent chose to expose. */
const KINDS: { kind: string; name: string; color: string; params: AnimParam[] }[] = [
  {
    kind: 'bounce',
    name: 'バウンド',
    color: '#7c3aed',
    params: [
      ms(900),
      {
        key: 'height',
        label: '高さ',
        type: 'range',
        min: 4,
        max: 80,
        step: 1,
        unit: 'px',
        value: 36
      },
      { key: 'squash', label: '着地でつぶれる', type: 'toggle', value: true }
    ]
  },
  {
    kind: 'pulse',
    name: 'パルス',
    color: '#db2777',
    params: [
      ms(1200),
      {
        key: 'scale',
        label: '大きさ',
        type: 'range',
        min: 1,
        max: 1.6,
        step: 0.02,
        unit: '倍',
        value: 1.25
      }
    ]
  },
  {
    kind: 'spin',
    name: '回転',
    color: '#0284c7',
    params: [
      ms(1400),
      {
        key: 'direction',
        label: '向き',
        type: 'select',
        options: ['右回り', '左回り'],
        value: '右回り'
      }
    ]
  },
  {
    kind: 'slide',
    name: 'スライドイン',
    color: '#059669',
    params: [
      ms(800),
      {
        key: 'distance',
        label: '距離',
        type: 'range',
        min: 10,
        max: 120,
        step: 2,
        unit: 'px',
        value: 60
      },
      ease('ease-out')
    ]
  },
  {
    kind: 'fade',
    name: 'フェード',
    color: '#d97706',
    params: [
      ms(1500),
      {
        key: 'min',
        label: '最小の濃さ',
        type: 'range',
        min: 0,
        max: 0.9,
        step: 0.05,
        unit: '',
        value: 0.15
      }
    ]
  },
  {
    kind: 'wave',
    name: '波',
    color: '#4f46e5',
    params: [
      ms(1000),
      { key: 'dots', label: '点の数', type: 'select', options: ['3', '5', '7'], value: '5' },
      {
        key: 'amp',
        label: '振れ幅',
        type: 'range',
        min: 2,
        max: 30,
        step: 1,
        unit: 'px',
        value: 12
      }
    ]
  },
  {
    kind: 'shake',
    name: 'シェイク',
    color: '#dc2626',
    params: [
      ms(500, 1500),
      {
        key: 'amount',
        label: '揺れ幅',
        type: 'range',
        min: 1,
        max: 20,
        step: 1,
        unit: 'px',
        value: 6
      }
    ]
  },
  {
    kind: 'flip',
    name: 'フリップ',
    color: '#0d9488',
    params: [
      ms(1600),
      { key: 'axis', label: '軸', type: 'select', options: ['X', 'Y'], value: 'Y' }
    ]
  },
  {
    kind: 'morph',
    name: 'モーフ',
    color: '#9333ea',
    params: [
      ms(2000),
      { key: 'round', label: '丸さ', type: 'range', min: 0, max: 50, step: 1, unit: '%', value: 50 }
    ]
  },
  {
    kind: 'orbit',
    name: '公転',
    color: '#2563eb',
    params: [
      ms(2000),
      {
        key: 'radius',
        label: '半径',
        type: 'range',
        min: 10,
        max: 60,
        step: 1,
        unit: 'px',
        value: 36
      }
    ]
  },
  {
    kind: 'blink',
    name: 'カーソル点滅',
    color: '#65a30d',
    params: [
      ms(900, 2000),
      { key: 'width', label: '太さ', type: 'range', min: 1, max: 8, step: 1, unit: 'px', value: 3 }
    ]
  },
  {
    kind: 'progress',
    name: 'プログレス',
    color: '#0891b2',
    params: [
      ms(2400, 6000),
      { key: 'bar', label: 'バーの色', type: 'color', value: '#22d3ee' },
      ease('ease-in-out')
    ]
  },
  {
    kind: 'ripple',
    name: '波紋',
    color: '#e11d48',
    params: [
      ms(1600),
      {
        key: 'spread',
        label: '広がり',
        type: 'range',
        min: 1.2,
        max: 3,
        step: 0.1,
        unit: '倍',
        value: 2.2
      }
    ]
  },
  {
    kind: 'swing',
    name: '振り子',
    color: '#ca8a04',
    params: [
      ms(1400),
      { key: 'angle', label: '角度', type: 'range', min: 5, max: 60, step: 1, unit: '°', value: 25 }
    ]
  },
  {
    kind: 'float',
    name: '浮遊',
    color: '#7c3aed',
    params: [
      ms(2400, 5000),
      {
        key: 'lift',
        label: '浮く高さ',
        type: 'range',
        min: 2,
        max: 30,
        step: 1,
        unit: 'px',
        value: 10
      },
      { key: 'shadow', label: '影', type: 'toggle', value: true }
    ]
  },
  {
    kind: 'glow',
    name: '発光',
    color: '#f59e0b',
    params: [
      ms(1800),
      {
        key: 'blur',
        label: 'にじみ',
        type: 'range',
        min: 2,
        max: 40,
        step: 1,
        unit: 'px',
        value: 18
      },
      { key: 'glow', label: '光の色', type: 'color', value: '#fbbf24' }
    ]
  },
  {
    kind: 'stagger',
    name: '時間差',
    color: '#16a34a',
    params: [
      ms(1200),
      {
        key: 'gap',
        label: 'ずらし',
        type: 'range',
        min: 0,
        max: 300,
        step: 10,
        unit: 'ms',
        value: 120
      }
    ]
  },
  {
    kind: 'heartbeat',
    name: '鼓動',
    color: '#be123c',
    params: [
      ms(1100),
      {
        key: 'scale',
        label: '大きさ',
        type: 'range',
        min: 1,
        max: 1.5,
        step: 0.02,
        unit: '倍',
        value: 1.18
      }
    ]
  },
  {
    kind: 'skeleton',
    name: 'スケルトン',
    color: '#64748b',
    params: [
      ms(1400, 4000),
      {
        key: 'shine',
        label: '光の幅',
        type: 'range',
        min: 10,
        max: 80,
        step: 5,
        unit: '%',
        value: 40
      }
    ]
  },
  {
    kind: 'loader',
    name: 'ローダー',
    color: '#0ea5e9',
    params: [
      ms(1000),
      {
        key: 'thick',
        label: '線の太さ',
        type: 'range',
        min: 2,
        max: 12,
        step: 1,
        unit: 'px',
        value: 5
      }
    ]
  }
]

/** How many may play at once before the memory guard steps in (the mock's stand-in for a measurement). */
export const PLAY_LIMIT = 8

export const anim = reactive({
  layers: new Map<string, AnimLayer>(),
  /** Play order, oldest first, so the guard stops the ones started longest ago. */
  order: [] as string[],
  /** The animations tab's own dock: one tab per animation looked at, plus one for a multiple selection. */
  dock: { panes: [{ tabs: [], active: null }] } as DockState,
  /** Consoles floating on screen, by tab. */
  floats: new Map<string, Vector>(),
  /** What the multiple-selection tab shows: the last selection of two or more. */
  multiIds: [] as string[],
  /** The last time the memory guard stopped some, for its notice. */
  guard: null as { stopped: string[]; free: string | null } | null,
  hovered: null as string | null,
  /** The playing code layer that takes the pointer itself, so its page scrolls and its controls work. */
  touched: null as string | null
})

export const playingIds = computed(() =>
  [...anim.layers.values()].filter((l) => l.playing).map((l) => l.nodeId)
)

export function animLayer(nodeId: string): AnimLayer | undefined {
  return anim.layers.get(nodeId)
}

export function play(ids: string[]) {
  for (const id of ids) {
    const layer = anim.layers.get(id)
    if (!layer || layer.playing) continue
    layer.playing = true
    layer.run++
    anim.order = [...anim.order.filter((x) => x !== id), id]
  }
  guardMemory()
}

export function stop(ids: string[]) {
  for (const id of ids) {
    const layer = anim.layers.get(id)
    if (layer) layer.playing = false
    if (anim.touched === id) anim.touched = null
  }
  anim.order = anim.order.filter((x) => !ids.includes(x))
}

export function stopAll() {
  stop([...anim.layers.keys()])
}

/** Plays them all when any is stopped, else stops them all. */
export function toggle(ids: string[]) {
  const layers = ids.map((id) => anim.layers.get(id)).filter((l): l is AnimLayer => !!l)
  if (layers.some((l) => !l.playing)) play(layers.map((l) => l.nodeId))
  else stop(layers.map((l) => l.nodeId))
}

/**
 * The memory guard: past the limit the machine can bear, stop the ones started longest ago and
 * say so. In the app the limit comes from measured free memory and frame time.
 */
function guardMemory() {
  const over = anim.order.length - PLAY_LIMIT
  if (over <= 0) return
  const stopped = anim.order.slice(0, over)
  stop(stopped)
  // The mock shows a measurement; a page cannot read free memory, so the app says the limit.
  const mocked = stopped.some((id) => anim.layers.get(id)?.source !== 'code')
  anim.guard = { stopped, free: mocked ? '0.9 GB' : null }
}

export function undoGuard() {
  if (!anim.guard) return
  const ids = anim.guard.stopped
  anim.guard = null
  for (const id of ids) {
    const layer = anim.layers.get(id)
    if (layer) {
      layer.playing = true
      layer.run++
    }
  }
}

/** The animation layers among `ids`. */
export function animsIn(ids: Iterable<string>): AnimLayer[] {
  return [...ids].map((id) => anim.layers.get(id)).filter((l): l is AnimLayer => !!l)
}

const BOARD = 'アニメーション案'
const COLS = 5
const CELL = 220
const GAP = 40

/**
 * Lays the board out once, as an agent asked for twenty animations would: a section right of
 * everything on the page, holding a 5 × 4 grid of frames, one animation each, all stopped.
 */
export function seedBoard(store: EditorStore) {
  const pageId = store.state.currentPageId
  const existing = store.graph.getChildren(pageId).find((n) => n.name === BOARD)
  if (existing) {
    register(store, existing.id)
    return
  }
  let right = 0
  let top = 0
  for (const node of store.graph.getChildren(pageId)) {
    const b = store.graph.getAbsoluteBounds(node.id)
    right = Math.max(right, b.x + b.width)
    if (top === 0) top = b.y
  }
  const rows = Math.ceil(KINDS.length / COLS)
  const width = COLS * CELL + (COLS + 1) * GAP
  const height = rows * CELL + (rows + 1) * GAP + 40
  const fill = (r: number, g: number, b: number) => [
    { type: 'SOLID' as const, color: { r, g, b, a: 1 }, opacity: 1, visible: true }
  ]
  const section = store.graph.createNode('SECTION', pageId, {
    name: BOARD,
    x: right + 400,
    y: top,
    width,
    height,
    fills: fill(0.09, 0.09, 0.11)
  })
  KINDS.forEach((k, i) => {
    store.graph.createNode('FRAME', section.id, {
      name: k.name,
      x: GAP + (i % COLS) * (CELL + GAP),
      y: 40 + GAP + Math.floor(i / COLS) * (CELL + GAP),
      width: CELL,
      height: CELL,
      cornerRadius: 16,
      fills: fill(0.14, 0.14, 0.17)
    })
  })
  register(store, section.id)
  store.requestRender()
}

function register(store: EditorStore, sectionId: string) {
  store.graph.getChildren(sectionId).forEach((node, i) => {
    const k = KINDS[i]
    if (!k || anim.layers.has(node.id)) return
    anim.layers.set(node.id, {
      nodeId: node.id,
      name: k.name,
      kind: k.kind,
      color: k.color,
      params: structuredClone(k.params),
      common: { speed: 1, loop: true, hoverPlay: false, delay: 0 },
      playing: false,
      run: 0,
      threadId: `t_anim_${i}`
    })
  })
  seedThreads(sectionId)
}

/**
 * The threads behind the board: one on the section, whose orchestrator split the request and
 * asked an animator for each cell, and those twenty children, each anchored to its own cell.
 */
function seedThreads(sectionId: string) {
  if (MOCK_THREADS.some((t) => t.id === 't_anim')) return
  const cells = [...anim.layers.values()]
  const parent: MockThread = {
    id: 't_anim',
    agent: AGENTS.orchestrator,
    title: 'アニメーション 20 案',
    state: 'complete',
    stateDetail: '20 本の子スレッドがすべて完了',
    anchor: null,
    anchorNodeId: sectionId,
    hop: 0,
    lines: [
      {
        role: 'user',
        author: 'sskyt',
        text: 'ローディングや強調に使える小さなアニメーションを 20 個作って'
      },
      {
        role: 'assistant',
        author: 'orchestrator',
        text: '種類が重ならないように 20 個に分け、セクションに 5×4 で枠を用意しました。1 枠ずつ @animator に依頼します。',
        tools: [
          { name: 'create_section', detail: 'アニメーション案', status: 'ok' },
          ...cells.map((cell) => ({
            name: 'start_thread',
            detail: `animator: ${cell.name}`,
            status: 'ok' as const,
            childThreadId: cell.threadId
          }))
        ]
      },
      {
        role: 'assistant',
        author: 'orchestrator',
        text: '20 本すべて完了しました。どれも止まった状態です。選んで ▶ で再生できます。'
      }
    ],
    usage: { tokens: '6.2k', cost: '$0.04' },
    updatedAtLabel: '今'
  }
  const children = cells.map((cell, i): MockThread => ({
    id: cell.threadId,
    agent: AGENTS.animator,
    title: cell.name,
    state: 'complete',
    stateDetail: '依頼元へ報告済み',
    anchor: null,
    anchorNodeId: cell.nodeId,
    parent: 't_anim',
    startedBy: 't_anim',
    hop: 1,
    summary: `${cell.name}のコードレイヤーを作成`,
    lines: [
      {
        role: 'user',
        author: 'orchestrator',
        text: `この枠に「${cell.name}」のアニメーションを作って。止めた状態で置き、調整できる値を項目にして`
      },
      {
        role: 'assistant',
        author: 'animator',
        text: `${cell.name}を作りました。項目は ${cell.params.map((p) => p.label).join('・')} です。`,
        tools: [
          { name: 'create_code_layer', detail: cell.name, status: 'ok' },
          { name: 'post_to_thread', detail: 't_anim', status: 'ok' }
        ]
      }
    ],
    usage: { tokens: `${(1.1 + (i % 5) * 0.2).toFixed(1)}k`, cost: '$0.01' },
    updatedAtLabel: '今'
  }))
  MOCK_THREADS.splice(0, 0, parent)
  for (const [i, child] of children.entries()) MOCK_THREADS.splice(1 + i, 0, child)
}

/** Whether a tab belongs to the animations' dock. */
export function isAnimTab(id: string): boolean {
  return id === MULTI_TAB || anim.layers.has(id)
}

/** The animations a console tab is about. */
export function tabAnims(id: string): AnimLayer[] {
  return id === MULTI_TAB ? animsIn(anim.multiIds) : animsIn([id])
}

/** A tab's title: the animation's name, or how many are in the multiple selection. */
export function tabLabel(id: string): string {
  return id === MULTI_TAB ? `${anim.multiIds.length} 個` : (anim.layers.get(id)?.name ?? '')
}

export function boardSectionId(store: EditorStore): string | null {
  return (
    store.graph.getChildren(store.state.currentPageId).find((n) => n.name === BOARD)?.id ?? null
  )
}
