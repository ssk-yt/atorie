/**
 * Mock data and UI state for the threads feature, shown with `?mock=threads` in development.
 * Nothing here talks to a Companion or to Claude; it exists to try the screens on the real
 * editor before the data model and APIs are final. Anchors are resolved by layer name in the
 * demo document ("1 · Hello" › "Hero" and so on), since generated IDs are not stable.
 */
import { computed, reactive, ref, type ComputedRef } from 'vue'

import type { Rect } from '@open-pencil/scene-graph/primitives'

import { propertiesTab } from '@/app/ai/chat/panel'
import { getActiveEditorStoreOrNull, type EditorStore } from '@/app/editor/active-store'
import { inShownIsle } from '@/app/editor/isles/shown'
import { threadsLive } from '@/app/threads/enabled'
import { ensureThreadsDocumentId } from '@/app/threads/live/identity'
import type { WindowPlace } from '@/app/threads/live/schema'
import { markUnsent, newThreadId } from '@/app/threads/live/unsent'

export type MockThreadState =
  | 'pending'
  | 'active'
  | 'awaitingInput'
  | 'complete'
  /** Complete, but its last run was stopped partway (fork): shown apart so it is not taken as done. */
  | 'stopped'
  | 'error'
  | 'readOnly'
  | 'closed'

export interface MockAgent {
  name: string
  color: string
}

export interface MockToolCall {
  name: string
  detail: string
  nodeLabel?: string
  status: 'ok' | 'running' | 'error'
  revertable?: boolean
  /** What was sent and what came back, shown when the group is expanded. */
  input?: string
  output?: string
  /** The child thread this call started (`start_thread`). */
  childThreadId?: string
}

export interface MockLine {
  role: 'user' | 'assistant' | 'system'
  author: string
  text?: string
  tools?: MockToolCall[]
  streaming?: boolean
  /** A line another thread sent to this one. */
  fromThread?: string
  /** The reply's run, for an assistant line that changed the document. */
  runId?: string
  /** How long the reply took, shown under it. */
  elapsed?: string
  /** Files sent with a person's message. */
  attachments?: MockAttachment[]
  /** The layers selected when it was sent. */
  layers?: MockLayerRef[]
  /** Comments it pointed to. */
  comments?: MockCommentRef[]
  /** The agent's CLI summarized the conversation here, or is doing it now. */
  compaction?: 'running' | 'done'
}

export interface MockAttachment {
  name: string
  kind: 'image' | 'file'
  /** A preview for an image: an object URL for a picked file, or a placeholder color. */
  url?: string
  tint?: string
  /** The picked file, kept (unproxied) until the message is sent. */
  file?: File
}

/** A layer a message is about: the selection when it was sent. */
export interface MockLayerRef {
  id: string
  name: string
}

/** A comment a message points to, picked with `#`. */
export interface MockCommentRef {
  id: string
  author: string
  text: string
}

/** What a composer holds before sending, per thread; an undone turn's message lands here. */
export interface MockDraft {
  text: string
  attachments: MockAttachment[]
  comments: MockCommentRef[]
  /** Selected layers left out of this message. */
  excludedLayers: string[]
}

/** One change a reply made: a property of a layer, from what to what. */
export interface MockChange {
  layer: string
  prop: string
  before: string
  after: string
  /** Someone changed it again since: what it is now, and who. */
  changedSince?: { now: string; by: string; at: string }
  reverted?: boolean
}

/** One reply's edits, as the history records them (04 §1.4 RunRecord). */
export interface MockRun {
  id: string
  seq: number
  at: string
  /** Whose machine ran it. */
  runner: string
  changes: MockChange[]
  /** Undone from the thread (some changes may have been kept, if changed since). */
  undone?: boolean
}

export interface MockThread {
  id: string
  agent: MockAgent
  title: string
  state: MockThreadState
  stateDetail: string
  /** Section name and subject name in the demo document; `null` anchors to the document. */
  anchor: { section: string; subject: string } | null
  /** A node ID chosen at runtime (threads started from the UI), used instead of `anchor`. */
  anchorNodeId?: string
  /** The page it was started on (`ThreadRecord.page`): its window shows only there. */
  pageId?: string
  /** Further layers the thread also anchors to; each shows the thread under its star badge. */
  moreAnchors?: { section: string; subject: string }[]
  /** A child of the subject the agent is touching right now, by name, for the highlight. */
  workingChild?: string
  originComment?: { author: string; text: string; id?: string }
  /** Shown nested under this thread: set only when an orchestrator started it. */
  parent?: string
  /** The thread whose agent started this one, nested or not. */
  startedBy?: string
  hop: number
  summary?: string
  /**
   * Whose machine holds the thread's lock; for another's, whether it went quiet (05 §9.3):
   * `unresponsive` after a minute, `silent` once the thread may be taken over.
   */
  runner?: { user: string; mine: boolean; health?: 'unresponsive' | 'silent' }
  /** Waiting for its turn on this machine (02 §2.2): the queue, memory, or a usage limit. */
  waiting?: boolean
  /** A tool call waiting for the person; live ones carry their request and deadline (epoch ms). */
  pendingPermission?: {
    tool: string
    code: string
    secondsLeft: number
    deadline?: number
    requestId?: string
  }
  lines: MockLine[]
  usage: { tokens: string; cost: string }
  updatedAtLabel: string
  /** The history: one entry per reply that changed the document. */
  runs?: MockRun[]
  /** Put away: out of the list, the badges and the dock, kept with its history until restored. */
  archived?: { by: string; at: string }
  /** Session settings shown in the composer; defaults apply when absent. */
  session?: {
    model: string
    effort: string
    mode: 'auto' | 'ask' | 'plan'
    contextUsed: number
    contextTotal: number
    sessionCost: string
  }
}

/** A roster whose initials stay distinct, so a monogram alone tells agents apart. */
export const AGENTS = reactive<Record<string, MockAgent>>({
  designer: { name: 'designer', color: '#7c3aed' },
  critic: { name: 'critic', color: '#059669' },
  animator: { name: 'animator', color: '#0284c7' },
  researcher: { name: 'researcher', color: '#d97706' },
  writer: { name: 'writer', color: '#db2777' },
  builder: { name: 'builder', color: '#4f46e5' },
  librarian: { name: 'librarian', color: '#0d9488' },
  tester: { name: 'tester', color: '#65a30d' },
  orchestrator: { name: 'orchestrator', color: '#475569' }
})

const FIXTURES: MockThread[] = [
  {
    id: 't_a1',
    agent: AGENTS.designer,
    title: '余白の調整',
    state: 'active',
    stateDetail: 'set_layout_child を呼び出し中 · 00:42',
    anchor: { section: '1 · Hello', subject: 'Hero' },
    workingChild: 'Title',
    originComment: { author: 'sskyt', text: '余白が詰まりすぎ @designer' },
    hop: 0,
    lines: [
      {
        role: 'assistant',
        author: 'designer',
        text: 'カードの内側余白とフィールド間隔を確認します。',
        tools: [
          {
            name: 'export_image',
            detail: '',
            nodeLabel: 'Hero',
            status: 'ok',
            input: '{ "id": "12:34", "scale": 1 }',
            output: '画像 1536×1117 (WebP, 92 KB)'
          },
          {
            name: 'set_layout',
            detail: 'padding 16 → 24',
            nodeLabel: 'Hero',
            status: 'ok',
            revertable: true,
            input: '{ "id": "12:34", "padding": 24 }',
            output:
              '{ "ok": true, "changed": ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] }'
          },
          {
            name: 'set_layout_child',
            detail: 'gap 12 → 16',
            nodeLabel: 'Title',
            status: 'running',
            input: '{ "id": "12:40", "gap": 16 }'
          }
        ]
      },
      {
        role: 'assistant',
        author: 'designer',
        text: 'フィールド間の余白を 16px に揃えています。完了後にスクリーンショットで確認し',
        streaming: true
      }
    ],
    pendingPermission: {
      tool: 'eval',
      code: "figma.currentPage.findAll(n => n.type === 'TEXT').forEach(…)",
      secondsLeft: 52
    },
    usage: { tokens: '12.4k', cost: '$0.08' },
    updatedAtLabel: '今',
    session: {
      model: 'Opus 5.5',
      effort: 'medium',
      mode: 'auto',
      contextUsed: 118_000,
      contextTotal: 1_000_000,
      sessionCost: '$0.84'
    }
  },
  {
    id: 't_a2',
    agent: AGENTS.animator,
    title: 'ホバーアニメーション',
    state: 'complete',
    stateDetail: '要約: lift 8px / 180ms ease-out',
    anchor: { section: '1 · Hello', subject: 'Hero' },
    hop: 0,
    summary: 'ホバーで 8px 浮き上がり、180ms ease-out。影は shadowColor で調整可能。',
    lines: [
      {
        role: 'user',
        author: 'sskyt',
        text: 'このカードにホバーで浮き上がるアニメーションを付けて。数値の確認は @ren に',
        layers: [{ id: '', name: 'Hero' }]
      },
      {
        role: 'assistant',
        author: 'animator',
        text: 'コードレイヤーを作成し、duration / lift / easing / shadow を項目にしました。選ぶと右パネルの「アニメーション」で調整できます。',
        tools: [
          {
            name: 'create_code_layer',
            detail: 'Hero / hover-lift',
            nodeLabel: 'Hero',
            status: 'ok',
            revertable: true
          },
          { name: 'capture_code_layer', detail: '', status: 'ok' }
        ]
      }
    ],
    usage: { tokens: '8.1k', cost: '$0.05' },
    updatedAtLabel: '2 時間前'
  },
  {
    id: 't_a3',
    agent: AGENTS.designer,
    title: 'ログイン画面 3 案',
    state: 'complete',
    stateDetail: '昨日 18:02 · 3 フレーム',
    anchor: { section: '1 · Hello', subject: 'Hero' },
    moreAnchors: [
      { section: '2 · Slots', subject: 'Players' },
      { section: '3 · Controls', subject: 'Controls' }
    ],
    hop: 0,
    summary: 'A: 中央カード、B: 左右分割、C: フルブリード。B を採用。',
    lines: [
      { role: 'user', author: 'sskyt', text: 'ログイン画面を 3 案' },
      { role: 'assistant', author: 'designer', text: '3 案を並べました。続きから指示できます。' }
    ],
    usage: { tokens: '31.0k', cost: '$0.21' },
    updatedAtLabel: '昨日'
  },
  {
    id: 't_b1',
    agent: AGENTS.designer,
    title: 'ボタン階層の見直し',
    state: 'awaitingInput',
    stateDetail: 'eval の許可を待っています',
    anchor: { section: '3 · Controls', subject: 'Controls' },
    hop: 0,
    runner: { user: 'mika', mine: false },
    lines: [
      {
        role: 'user',
        author: 'mika',
        text: 'プライマリとセカンダリの差をはっきりさせて @designer'
      },
      {
        role: 'assistant',
        author: 'designer',
        text: '@critic に視認性の批評を依頼します。',
        tools: [
          {
            name: 'start_thread',
            detail: 'critic: ボタンの視認性',
            status: 'ok',
            childThreadId: 't_b1_c'
          }
        ]
      },
      {
        role: 'user',
        author: 'critic',
        text: 'プライマリは塗り、セカンダリは線のみに。コントラスト比 4.5 以上を推奨。',
        fromThread: 't_b1_c'
      },
      {
        role: 'assistant',
        author: 'designer',
        text: '@sskyt セカンダリは線のみにしますか、それとも薄い塗りにしますか'
      }
    ],
    usage: { tokens: '5.2k', cost: '$0.03' },
    updatedAtLabel: '5 分前'
  },
  {
    id: 't_b1_c',
    agent: AGENTS.critic,
    title: '批評: ボタンの視認性',
    state: 'complete',
    stateDetail: '依頼元へ報告済み',
    anchor: { section: '3 · Controls', subject: 'Controls' },
    // Started by designer, not an orchestrator: listed beside it, not under it.
    startedBy: 't_b1',
    hop: 1,
    summary: 'プライマリは塗り、セカンダリは線のみ。コントラスト比 4.5 以上。',
    lines: [
      { role: 'user', author: 'designer', text: 'このボタン群の視認性を批評して' },
      {
        role: 'assistant',
        author: 'critic',
        text: 'プライマリは塗り、セカンダリは線のみに。コントラスト比 4.5 以上を推奨。',
        tools: [{ name: 'post_to_thread', detail: 't_b1', status: 'ok' }]
      }
    ],
    usage: { tokens: '2.0k', cost: '$0.01' },
    updatedAtLabel: '6 分前'
  },
  {
    // Scene 7: mika's machine is running it right now; you can watch, and send once it is done.
    id: 't_lock',
    agent: AGENTS.designer,
    title: 'ボタンの状態を追加',
    state: 'active',
    stateDetail: 'mika のマシンで実行中',
    anchor: { section: '3 · Controls', subject: 'Controls' },
    workingChild: 'Play',
    hop: 0,
    runner: { user: 'mika', mine: false },
    lines: [
      {
        role: 'user',
        author: 'mika',
        text: '各ボタンに hover と disabled の状態を足して @designer'
      },
      {
        role: 'assistant',
        author: 'designer',
        text: 'Primary から順に、hover は明度を 8% 上げ、disabled は不透明度 40% にします。',
        streaming: true,
        tools: [
          {
            name: 'create_component_set',
            detail: 'Button / Primary',
            nodeLabel: 'Controls',
            status: 'ok'
          },
          {
            name: 'set_fill',
            detail: 'hover: #3B82F6 → #4F8FF7',
            nodeLabel: 'Primary',
            status: 'running'
          }
        ]
      }
    ],
    usage: { tokens: '3.1k', cost: '$0.02' },
    updatedAtLabel: 'たった今'
  },
  {
    id: 't_p1',
    agent: AGENTS.designer,
    title: '全体のトーン',
    state: 'complete',
    stateDetail: '文書全体 · 点コメント起点',
    anchor: null,
    originComment: { author: 'sskyt', text: '全体にもう少し暗いトーンで @designer' },
    hop: 0,
    summary: '背景を #0E0E12 → #0A0A0E、カードの面を 1 段暗く。コントラスト比は維持。',
    lines: [
      {
        role: 'assistant',
        author: 'designer',
        text: 'ページ背景とカード面を 1 段暗くしました。文字のコントラスト比は 4.5 以上を維持しています。',
        tools: [
          {
            name: 'set_fill',
            detail: 'Tour 背景 #0E0E12 → #0A0A0E',
            status: 'ok',
            revertable: true,
            input: '{ "id": "0:1", "color": "#0A0A0E" }',
            output: '{ "ok": true }'
          }
        ]
      }
    ],
    usage: { tokens: '6.3k', cost: '$0.04' },
    updatedAtLabel: '1 時間前'
  },
  {
    id: 't_c1',
    agent: AGENTS.designer,
    title: 'フォーム検証の文言',
    state: 'pending',
    stateDetail: '順番待ち · 同時実行が上限の 3 本',
    anchor: { section: '7 · Lint', subject: 'Sign-in' },
    hop: 0,
    lines: [{ role: 'user', author: 'sskyt', text: 'エラーメッセージの文言を統一して' }],
    usage: { tokens: '0', cost: '$0.00' },
    updatedAtLabel: '1 分前'
  }
]

/** A layer with many threads, to see the list scroll. */
const MANY: MockThread[] = Array.from({ length: 14 }, (_, i) => {
  const agents = [AGENTS.designer, AGENTS.critic, AGENTS.animator]
  const states: MockThreadState[] = [
    'complete',
    'complete',
    'complete',
    'complete',
    'error',
    'complete'
  ]
  const titles = [
    'スロットの命名',
    'カード間隔の統一',
    'ダークモード検証',
    'アイコン差し替え',
    'タイポグラフィ見直し',
    '余白トークン化',
    'ホバー状態の追加',
    'フォーカスリング',
    '空状態のデザイン',
    'ローディング表示',
    'エラー表示',
    'レスポンシブ確認',
    '翻訳の長さ確認',
    'アクセシビリティ監査'
  ]
  return {
    id: `t_m${i + 1}`,
    agent: agents[i % 3],
    title: titles[i],
    state: states[i % states.length],
    stateDetail: `${14 - i} 日前`,
    anchor: { section: '2 · Slots', subject: 'Players' },
    hop: 0,
    summary: `${titles[i]}を反映済み。`,
    lines: [
      { role: 'user', author: 'sskyt', text: `${titles[i]}をお願い` },
      { role: 'assistant', author: agents[i % 3].name, text: `${titles[i]}を反映しました。` }
    ],
    usage: { tokens: `${(i + 1) * 1.3}k`, cost: `$0.0${i % 9}` },
    updatedAtLabel: `${14 - i} 日前`
  }
})
for (const thread of MANY) FIXTURES.push(thread)
// Scene 6: a finished thread with three replies that changed the document, for the history.
FIXTURES.push({
  id: 't_hist',
  agent: AGENTS.designer,
  title: 'カードとボタンの整え',
  state: 'complete',
  stateDetail: '3 回の返答で 8 か所を変更',
  anchor: { section: '2 · Slots', subject: 'Players' },
  hop: 0,
  lines: [
    {
      role: 'user',
      author: 'sskyt',
      text: 'カードの余白をそろえて',
      layers: [
        { id: '', name: 'Night Drive' },
        { id: '', name: 'Side B' },
        { id: '', name: 'Lo-fi Hours' }
      ]
    },
    {
      role: 'assistant',
      author: 'designer',
      runId: 'r_h1',
      elapsed: '14s',
      text: '3 枚のカードの内側の余白を 24px から 16px にそろえました。',
      tools: [
        {
          name: 'set_layout',
          detail: 'Night Drive, Side B, Lo-fi Hours',
          status: 'ok',
          revertable: true
        }
      ]
    },
    { role: 'user', author: 'sskyt', text: '再生ボタンをもう少し目立たせて' },
    {
      role: 'assistant',
      author: 'designer',
      runId: 'r_h2',
      elapsed: '22s',
      text: '再生ボタンを濃い青にし、角丸を 8px にしました。',
      tools: [
        { name: 'set_fill', detail: 'Play', status: 'ok', revertable: true },
        { name: 'set_corner_radius', detail: 'Play', status: 'ok', revertable: true }
      ]
    },
    {
      role: 'user',
      author: 'sskyt',
      text: 'カードに影も付けて。こんな感じの柔らかい影で',
      layers: [{ id: '', name: 'Players' }],
      comments: [{ id: '', author: 'mika', text: 'この 3 枚のカード、間隔をそろえたい' }],
      attachments: [
        { name: '影の参考.png', kind: 'image', tint: 'linear-gradient(135deg,#334155,#0f172a)' },
        { name: 'shadow-tokens.json', kind: 'file' }
      ]
    },
    {
      role: 'assistant',
      author: 'designer',
      runId: 'r_h3',
      elapsed: '9s',
      text: '3 枚のカードに影を付けました。',
      tools: [
        {
          name: 'set_effects',
          detail: 'Night Drive, Side B, Lo-fi Hours',
          status: 'ok',
          revertable: true
        }
      ]
    }
  ],
  runs: [
    {
      id: 'r_h1',
      seq: 1,
      at: '昨日 18:20',
      runner: 'sskyt',
      changes: ['Night Drive', 'Side B', 'Lo-fi Hours'].map((layer) => ({
        layer,
        prop: '内側の余白',
        before: '24',
        after: '16'
      }))
    },
    {
      id: 'r_h2',
      seq: 2,
      at: '12 分前',
      runner: 'sskyt',
      changes: [
        {
          layer: 'Play',
          prop: '塗り',
          before: '#8B5CF6',
          after: '#1D4ED8',
          changedSince: { now: '#2563EB', by: 'ren', at: '5 分前' }
        },
        { layer: 'Play', prop: '角丸', before: '22', after: '8' }
      ]
    },
    {
      id: 'r_h3',
      seq: 3,
      at: '3 分前',
      runner: 'sskyt',
      changes: ['Night Drive', 'Side B', 'Lo-fi Hours'].map((layer) => ({
        layer,
        prop: '影',
        before: 'なし',
        after: '0 8 24 · 30%'
      }))
    }
  ],
  usage: { tokens: '7.8k', cost: '$0.05' },
  updatedAtLabel: '3 分前'
})

/** Scene 6's example as it starts, to put back each time the scene opens. */
// Only its lines and runs: the thread also points at its agent, which is reactive and cannot be copied.
const histFixture = FIXTURES.find((t) => t.id === 't_hist')
const HIST_START = histFixture
  ? { lines: structuredClone(histFixture.lines), runs: structuredClone(histFixture.runs) }
  : null

export function resetHistThread() {
  const thread = MOCK_THREADS.find((t) => t.id === 't_hist')
  if (!thread || !HIST_START) return
  thread.lines = structuredClone(HIST_START.lines)
  thread.runs = structuredClone(HIST_START.runs)
}

/** Every thread; reactive, so threads agents start later show up everywhere at once. */
export const MOCK_THREADS = reactive<MockThread[]>(threadsLive ? [] : FIXTURES)

// Outside the mock the roster comes from the document's agents; until they load, the template.
// The fixtures above are built either way, from the full roster, and are not shown.
if (threadsLive) {
  for (const name of Object.keys(AGENTS))
    if (name !== 'designer') Reflect.deleteProperty(AGENTS, name)
}

/**
 * What the scheduler shows (Q-07): runs against the ceiling, and the usage limits of each coding
 * agent found on this machine. Claude Code has a 5-hour window, a weekly one, and weekly ones per
 * model; Codex a 5-hour and a weekly one. An agent that is not installed shows nothing.
 */
export const SCHEDULER = reactive({
  running: threadsLive ? 0 : 2,
  ceiling: 3,
  // Outside the mock, usage limits come with the Companion's rate-limit notices (phase 2).
  providers: threadsLive
    ? []
    : [
        {
          id: 'claude',
          name: 'Claude Code',
          installed: true,
          limits: [
            { label: '5 時間', used: 62, resetsIn: '1h40m' },
            { label: '7 日', used: 41, resetsIn: '3 日' },
            { label: 'Fable · 7 日', used: 93, resetsIn: '3 日' }
          ]
        },
        {
          id: 'codex',
          name: 'Codex',
          installed: true,
          limits: [
            { label: '5 時間', used: 15, resetsIn: '4h10m' },
            { label: '7 日', used: 22, resetsIn: '5 日' }
          ]
        }
      ]
})

/** Which mock screen is showing; the scene bar sets it, and components react. */
export const scene = ref(1)

export const mockUI = reactive({
  /** A thread whose composer should take the keyboard focus once it is drawn (a thread just started). */
  focusComposer: null as string | null,
  /** Composer drafts by thread. */
  drafts: new Map<string, MockDraft>(),
  /** A line a notification pointed at, highlighted for a moment in its thread's window. */
  flash: null as { threadId: string; quote: string } | null,
  /** Threads whose floating window is open. */
  openWindows: new Set<string>(),
  focused: null as string | null,
  /** The node whose thread list popover is open. */
  listFor: null as string | null,
  /** Comment card variant on the comment screen. */
  commentVariant: 'A' as 'A' | 'B',
  /** Window offsets from the anchor's top-right, in canvas units. */
  offsets: new Map<string, WindowPlace>(),
  /** Personal preference: below this zoom, lists and windows shrink with the canvas. 0 = never. */
  scaleBelowZoom: 0.6 as number,
  /** Personal preference: below this zoom, windows fold into a one-line tag at full size. 0 = never. */
  foldBelowZoom: 0.35 as number,
  /** Which done/failed mark set to show: A circles, B bare glyphs, C dots. */
  markSet: 'B' as 'A' | 'B' | 'C',
  /** How an AI avatar differs from a person's: compared in the scene bar. */
  /** Decided: B, a small sparkle badge at the avatar's bottom-right. */
  aiMark: 'B' as 'A' | 'B' | 'C' | 'D',
  /** Stacking order of floating overlays, back to front: thread IDs and 'list' for the badge popover. */
  zOrder: [] as string[],
  /** Comment thread ID → the AI threads it started. */
  commentThreads: new Map<string, string[]>(),
  /** Floating windows folded to their header. */
  collapsed: new Set<string>(),
  /** Which icon the docked bar uses for "undock": compared in the scene bar. */
  undockMark: 'B' as 'A' | 'B' | 'C' | 'D',
  /** The right-panel dock: one pane, or two stacked panes; each holds tabs of thread IDs. */
  dock: { panes: [{ tabs: [] as string[], active: null as string | null }] as DockPane[] },
  /** A request from the dock to open a thread floating at a screen point; the layer consumes it. */
  floatAt: null as { threadId: string; clientX: number; clientY: number } | null,
  /** A thread whose window the view should show, once it is drawn; the layer consumes it. */
  reveal: null as string | null,
  /** A thread whose window grew and should stay clear of the canvas toolbar; the layer consumes it. */
  lift: null as string | null,
  /** A floating window being dragged over the UI, so the right panel can offer a drop target. */
  windowDrag: null as { threadId: string; clientX: number; clientY: number } | null,
  /** Where the dragged window would land in the right panel, as the panel's guide reports it. */
  dockDropZone: null as DockDropZone | null,
  /** The refusal being shown, for a moment, and when it was made (to replay it on each try). */
  lockRefused: null as { threadId: string; at: number } | null
})

export type DockDropZone = 'center' | 'top' | 'bottom'

/** Dock a thread where a drop guide pointed: as a tab, or into a pane above or below. */
export interface DockPane {
  tabs: string[]
  active: string | null
}

/** A dock of tabbed panes, split upper and lower: the chats', or the animations'. */
export interface DockState {
  panes: DockPane[]
}

export function dockIds(dock: DockState): string[] {
  return dock.panes.flatMap((pane) => pane.tabs)
}

/** Takes `id` out of every pane; an emptied second pane goes, one pane always stays. */
export function dockRemove(dock: DockState, id: string) {
  for (const pane of dock.panes) {
    pane.tabs = pane.tabs.filter((t) => t !== id)
    if (pane.active === id) pane.active = pane.tabs[0] ?? null
  }
  dock.panes = dock.panes.filter((pane, i) => i === 0 || pane.tabs.length > 0)
}

/** Puts `id` in a pane as its active tab, moving it if it was elsewhere. */
export function dockAdd(dock: DockState, id: string, paneIndex = 0) {
  for (const pane of dock.panes) {
    pane.tabs = pane.tabs.filter((t) => t !== id)
    if (pane.active === id) pane.active = pane.tabs[0] ?? null
  }
  while (dock.panes.length <= paneIndex) dock.panes.push({ tabs: [], active: null })
  const pane = dock.panes[paneIndex]
  pane.tabs.push(id)
  pane.active = id
  dock.panes = dock.panes.filter((p, i) => i === 0 || p.tabs.length > 0)
}

/** Docks `id` where it was dropped: as a tab of the whole dock, or into the upper or lower part. */
export function dockAddAt(dock: DockState, id: string, zone: DockDropZone, activePane = 0) {
  const panes = dock.panes
  if (zone === 'center' || dockIds(dock).filter((t) => t !== id).length === 0) {
    dockAdd(dock, id, activePane)
    return
  }
  if (panes.length >= 2) {
    dockAdd(dock, id, zone === 'top' ? 0 : 1)
    return
  }
  if (zone === 'bottom') {
    dockAdd(dock, id, 1)
    return
  }
  // A new pane above: take it out first, then dock into the new first pane.
  dockRemove(dock, id)
  dock.panes.unshift({ tabs: [], active: null })
  dockAdd(dock, id, 0)
}

export function dockThreadAt(id: string, zone: DockDropZone) {
  const active = mockUI.dock.panes.findIndex((pane) => pane.active === mockUI.focused)
  mockUI.openWindows.delete(id)
  dockAddAt(mockUI.dock, id, zone, Math.max(0, active))
  afterDock(id)
}

export function dockThread(id: string, paneIndex = 0) {
  mockUI.openWindows.delete(id)
  dockAdd(mockUI.dock, id, paneIndex)
  afterDock(id)
}

/** Docking means "work on this now": show the chats, and leave the Comment tool, whose list takes the side panel. */
function afterDock(id: string) {
  mockUI.focused = id
  const store = getActiveEditorStoreOrNull()
  if (store?.state.activeTool === 'COMMENT') store.setTool('SELECT')
  propertiesTab.value = 'ai'
}

export function undockThread(id: string) {
  dockRemove(mockUI.dock, id)
}

export function dockedThreadIds(): string[] {
  return dockIds(mockUI.dock)
}

let newThreadCount = 0
/** Start an empty thread from the UI: beside the selected layer, or on the document. */
export function newThread(
  anchorNodeId: string | null,
  anchorName: string | null,
  agentName = 'designer'
): MockThread {
  newThreadCount += 1
  const thread: MockThread = {
    id: threadsLive ? newThreadId() : `t_new${newThreadCount}`,
    agent: AGENTS[agentName] ?? AGENTS.designer,
    title: anchorName ? `${anchorName} について` : '新しいスレッド',
    state: 'pending',
    stateDetail: '最初の指示を待っています',
    anchor: null,
    anchorNodeId: anchorNodeId ?? undefined,
    pageId: getActiveEditorStoreOrNull()?.state.currentPageId,
    hop: 0,
    lines: [],
    usage: { tokens: '0', cost: '$0.00' },
    updatedAtLabel: '今'
  }
  if (threadsLive) {
    markUnsent(thread.id)
    // The document gets the ID its threads are kept under now, so this one is kept on this
    // device until it is sent (04 §2.2).
    const store = getActiveEditorStoreOrNull()
    if (store) ensureThreadsDocumentId(store)
  }
  MOCK_THREADS.unshift(thread)
  return thread
}

/** Put a floating overlay on top of the others. */
export function bringToFront(key: string) {
  // Already in front: leave the order alone, so a press does not re-render every window.
  if (mockUI.zOrder.at(-1) === key) return
  mockUI.zOrder = [...mockUI.zOrder.filter((k) => k !== key), key]
}

export function zIndexOf(key: string): number {
  const i = mockUI.zOrder.indexOf(key)
  return 10 + (i === -1 ? 0 : i)
}

export function openThread(id: string) {
  // A thread's window stands on its own page: opening it from elsewhere goes there (fork).
  const page = MOCK_THREADS.find((thread) => thread.id === id)?.pageId
  const store = getActiveEditorStoreOrNull()
  if (page && store && store.state.currentPageId !== page && store.graph.getNode(page))
    void store.switchPage(page)
  mockUI.openWindows.add(id)
  mockUI.focused = id
  mockUI.listFor = null
  bringToFront(id)
}

/**
 * Opens a related thread (parent or child) as a window just right of the window it was opened
 * from, or left of it when the canvas has no room on the right. Measured on screen, so the gap is
 * the same at any zoom; from a docked thread it opens where it normally would.
 */
export function openBeside(id: string, fromId: string) {
  const from = document.querySelector(`[data-thread-window="${fromId}"]`)
  const area = document.querySelector('[data-canvas-overlay="threads"]')
  if (mockUI.openWindows.has(id) || !from || !area) {
    openThread(id)
    return
  }
  const r = from.getBoundingClientRect()
  const a = area.getBoundingClientRect()
  const gap = 12
  const x =
    r.right + gap + r.width <= a.right
      ? r.right + gap
      : Math.max(a.left + gap, r.left - gap - r.width)
  // The canvas layer turns this screen point into the window's place and opens it.
  mockUI.floatAt = { threadId: id, clientX: x, clientY: r.top }
}

/**
 * Opens a thread picked from a list and shows it: a docked one becomes its pane's tab, and a
 * floating one the view moves to when it is off screen, as it may be where it was last placed.
 */
export function showThread(id: string) {
  const pane = mockUI.dock.panes.find((p) => p.tabs.includes(id))
  if (!pane) {
    openThread(id)
    mockUI.reveal = id
    return
  }
  // Docked, it is not a floating window as well (fork: it opened as both).
  pane.active = id
  mockUI.focused = id
  mockUI.listFor = null
  // The dock sits in the side panel's chat tab, which another tab may cover (fork).
  propertiesTab.value = 'ai'
}

/**
 * Opens a thread with no layer to stand beside in the middle of the view, where the canvas
 * layer opens a new one, rather than where it was last, which the view may have left; a docked
 * thread shows in the dock as usual.
 */
export function openInView(id: string) {
  const area = document.querySelector('[data-canvas-overlay="threads"]')
  if (!area || dockedThreadIds().includes(id)) {
    showThread(id)
    return
  }
  const a = area.getBoundingClientRect()
  // The canvas layer's own middle of the view (`viewCenter` in ThreadsLayer.vue).
  mockUI.floatAt = {
    threadId: id,
    clientX: a.left + a.width / 2 - 192,
    clientY: a.top + a.height / 3
  }
}

export function closeThread(id: string) {
  mockUI.openWindows.delete(id)
  if (mockUI.focused === id) mockUI.focused = null
}

export function threadById(id: string): MockThread | undefined {
  return MOCK_THREADS.find((thread) => thread.id === id)
}

export function childrenOf(id: string, archived = false): MockThread[] {
  return MOCK_THREADS.filter((thread) => thread.parent === id && !!thread.archived === archived)
}

export function roots(archived = false): MockThread[] {
  return MOCK_THREADS.filter((thread) => !thread.parent && !!thread.archived === archived)
}

/** A thread at work, or waiting to start, is not put away (04 §1.2). */
export function canArchive(thread: MockThread) {
  return thread.state !== 'active' && thread.state !== 'awaitingInput' && !thread.waiting
}

/**
 * Puts a thread away, with the threads an orchestrator started under it, and closes it wherever
 * it is open. Returns what was archived, so it can be restored.
 */
export function archiveThread(id: string, by: string): string[] {
  const thread = threadById(id)
  if (!thread || !canArchive(thread)) return []
  const ids = [id, ...MOCK_THREADS.filter((t) => t.parent === id && !t.archived).map((t) => t.id)]
  for (const tid of ids) {
    const t = threadById(tid)
    if (!t) continue
    t.archived = { by, at: '今' }
    mockUI.openWindows.delete(tid)
    dockRemove(mockUI.dock, tid)
    if (mockUI.focused === tid) mockUI.focused = null
  }
  return ids
}

export function restoreThreads(ids: string[]) {
  for (const id of ids) {
    const t = threadById(id)
    if (t) delete t.archived
  }
}

/** Resolve a mock anchor to a node ID on the current page, by section and subject name. */
export function resolveAnchorId(
  store: EditorStore,
  anchor: MockThread['anchor'],
  childName?: string
): string | null {
  if (!anchor) return null
  const page = store.state.currentPageId
  const section = store.graph.getChildren(page).find((node) => node.name === anchor.section)
  if (!section) return null
  const subject = store.graph.getChildren(section.id).find((node) => node.name === anchor.subject)
  if (!subject) return null
  if (!childName) return subject.id
  const child = findDescendant(store, subject.id, childName)
  return child ?? subject.id
}

function findDescendant(store: EditorStore, id: string, name: string): string | null {
  for (const child of store.graph.getChildren(id)) {
    if (child.name === name) return child.id
    const found = findDescendant(store, child.id, name)
    if (found) return found
  }
  return null
}

/** The node a thread anchors to: a runtime node ID, or the named demo layer. */
export function threadAnchorId(
  store: EditorStore,
  thread: MockThread,
  childName?: string
): string | null {
  if (thread.anchorNodeId)
    return store.graph.getNode(thread.anchorNodeId) ? thread.anchorNodeId : null
  return resolveAnchorId(store, thread.anchor, childName)
}

/** Every node a thread anchors to, in order; the first is where its window opens. */
export function threadAnchorIds(store: EditorStore, thread: MockThread): string[] {
  const first = threadAnchorId(store, thread)
  const rest = (thread.moreAnchors ?? [])
    .map((anchor) => resolveAnchorId(store, anchor))
    .filter((id): id is string => !!id)
  return first ? [first, ...rest] : rest
}

export interface AnchoredGroup {
  nodeId: string
  bounds: Rect
  threads: MockThread[]
}

/** Threads grouped by the node they anchor to, with the node's current bounds. */
export function useAnchoredGroups(store: EditorStore): ComputedRef<AnchoredGroup[]> {
  return computed(() => {
    void store.state.sceneVersion
    void store.state.currentPageId
    const groups = new Map<string, AnchoredGroup>()
    for (const thread of MOCK_THREADS) {
      // Archived threads leave the canvas: no badge, no list.
      if (thread.archived) continue
      for (const nodeId of threadAnchorIds(store, thread)) {
        if (!inShownIsle(store, nodeId)) continue
        let group = groups.get(nodeId)
        if (!group) {
          group = { nodeId, bounds: store.graph.getAbsoluteBounds(nodeId), threads: [] }
          groups.set(nodeId, group)
        }
        group.threads.push(thread)
      }
    }
    return [...groups.values()]
  })
}

export const STATE_LABEL: Record<MockThreadState, string> = {
  pending: '待機',
  active: '実行中',
  awaitingInput: '入力待ち',
  complete: '完了',
  stopped: '停止',
  error: 'エラー',
  readOnly: '読み取り専用',
  closed: '閉じた'
}

/** How long a line a notice, search hit, or badge list pointed at stays highlighted (05 §4.6). */
export const FLASH_MS = 2500

/** Highlights one line of a thread for a moment, as opening it from a notice or a search does. */
export function flashLine(threadId: string, quote: string) {
  mockUI.flash = { threadId, quote }
  setTimeout(() => mockUI.flash?.threadId === threadId && (mockUI.flash = null), FLASH_MS)
}
