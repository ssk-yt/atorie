/**
 * The mock's notifications: mentions and replies from comments, and what agents need or finished.
 * The same list backs both trial placements, a bell beside Share and a tab in the left panel.
 */
import { computed, reactive } from 'vue'

/** `continued`: someone sent into a thread you started. `takeover`: your thread's run moved to someone else's machine. */
export type InboxKind =
  | 'mention'
  | 'reply'
  | 'permission'
  | 'done'
  | 'question'
  | 'continued'
  | 'takeover'
export type InboxFilter = 'all' | 'mention' | 'reply' | 'ai'

export type InboxItem = {
  id: string
  kind: InboxKind
  /** Who it is from: a member, or an agent (named in AGENTS). */
  from: string
  agent?: boolean
  /** The document it happened in; `null` is the one open now. */
  document: string | null
  /** Where in it: a layer name, or 文書 for a pin on no layer. */
  where: string
  text: string
  at: string
  unread: boolean
  /** Where it opens: a thread, with the words of the line to point at… */
  threadId?: string
  quote?: string
  /** …or a comment on the canvas, found by words in it or in a reply. */
  commentQuote?: string
  /** A thread running on someone else's machine: whose. */
  runner?: string
  /** For permission requests: the tool waiting. */
  tool?: string
  /** Live: where it is kept (Cloud's thread notices or comments, or this machine), and its IDs. */
  source?: 'thread' | 'comment' | 'local'
  documentId?: string
  commentThreadId?: string
}

export const inbox = reactive({
  items: [
    {
      id: 'n9',
      kind: 'question',
      from: 'designer',
      agent: true,
      runner: 'mika',
      document: null,
      where: 'Controls',
      text: '@sskyt Secondary の hover は線を太くする案でよいですか',
      at: 'たった今',
      unread: true,
      threadId: 't_lock',
      quote: 'Primary から順に'
    },
    {
      id: 'n10',
      kind: 'continued',
      from: 'mika',
      document: null,
      where: 'Players',
      text: '「カードとボタンの整え」に送りました: 余白も 4px 刻みにそろえて',
      at: '1 分前',
      unread: true,
      threadId: 't_hist'
    },
    {
      id: 'n11',
      kind: 'takeover',
      from: 'ren',
      document: null,
      where: 'Hero',
      text: 'あなたのマシンが 5 分応答しなかったため、「余白の調整」を ren のマシンで続けています',
      at: '8 分前',
      unread: true,
      threadId: 't_a1'
    },
    {
      id: 'n1',
      kind: 'permission',
      from: 'designer',
      agent: true,
      document: null,
      where: 'Hero',
      text: 'eval の実行を許可しますか',
      tool: 'eval',
      at: '今',
      unread: true,
      threadId: 't_a1',
      quote: 'permission'
    },
    {
      id: 'n2',
      kind: 'question',
      from: 'designer',
      agent: true,
      document: null,
      where: 'Controls',
      text: '@sskyt セカンダリは線のみにしますか、それとも薄い塗りにしますか',
      at: '2 分前',
      unread: true,
      threadId: 't_b1',
      quote: 'セカンダリは線のみにしますか'
    },
    {
      id: 'n3',
      kind: 'mention',
      from: 'mika',
      document: null,
      where: 'Players',
      text: '@sskyt この 3 枚のカード、間隔をそろえたい',
      at: '12 分前',
      unread: true,
      commentQuote: 'この 3 枚のカード'
    },
    {
      id: 'n4',
      kind: 'done',
      from: 'animator',
      agent: true,
      document: null,
      where: 'Hero',
      text: 'コードレイヤーを作成し、duration / lift / easing / shadow を項目にしました',
      at: '2 時間前',
      unread: true,
      threadId: 't_a2',
      quote: 'コードレイヤーを作成し'
    },
    {
      id: 'n5',
      kind: 'reply',
      from: 'ren',
      document: null,
      where: '文書',
      text: 'トーン、これくらいで良さそう',
      at: '3 時間前',
      unread: false,
      commentQuote: 'トーン、これくらいで良さそう'
    },
    {
      id: 'n6',
      kind: 'mention',
      from: 'ren',
      document: 'LP リニューアル',
      where: 'Pricing',
      text: '@sskyt 料金表の強調色を見てほしい',
      at: '昨日',
      unread: true
    },
    {
      id: 'n7',
      kind: 'done',
      from: 'writer',
      agent: true,
      document: 'LP リニューアル',
      where: 'Hero Copy',
      text: '見出しを 3 案書きました',
      at: '昨日',
      unread: false
    },
    {
      id: 'n8',
      kind: 'reply',
      from: 'mika',
      document: 'Design System',
      where: 'Button',
      text: 'サイズは S / M / L の 3 つで確定で',
      at: '2 日前',
      unread: false
    }
  ] as InboxItem[],
  filter: 'all' as InboxFilter,
  onlyUnread: false
})

const AI_KINDS = new Set<InboxKind>(['permission', 'done', 'question'])

export const inboxShown = computed(() =>
  inbox.items.filter((item) => {
    if (inbox.onlyUnread && !item.unread) return false
    if (inbox.filter === 'all') return true
    if (inbox.filter === 'ai') return AI_KINDS.has(item.kind)
    return item.kind === inbox.filter
  })
)

export const inboxUnread = computed(() => inbox.items.filter((item) => item.unread).length)

export function markAllRead() {
  for (const item of inbox.items) item.unread = false
}

export function dismiss(id: string) {
  inbox.items = inbox.items.filter((item) => item.id !== id)
}
