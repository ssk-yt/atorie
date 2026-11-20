/**
 * Mentions in the mock's thread and comment text: `@name` naming an agent, a member, or a layer.
 * The real format will be links (`[@Ana](openpencil://person/<id>)`, as comments already write
 * them); the mock keeps plain text and resolves names against what it knows.
 */
import { reactive } from 'vue'

import type { EditorStore } from '@/app/editor/active-store'

import { AGENTS, type MockAgent } from './store'

/** People on the document in the mock; the first is you. */
export const MEMBERS = [
  { id: 'sskyt', name: 'sskyt', color: '#e11d48', you: true },
  { id: 'mika', name: 'mika', color: '#ea580c' },
  { id: 'ren', name: 'ren', color: '#0891b2' }
] as const

export type MentionTarget =
  | { kind: 'agent'; name: string; agent: MockAgent }
  | { kind: 'member'; name: string; color: string; you: boolean }
  | { kind: 'layer'; name: string; nodeId: string; type: string }

export type MentionSegment = { text: string } | { text: string; target: MentionTarget }

/** Layers worth naming: the page's sections and their direct children. */
/** The layers worth naming, for code that resolves a layer by name. */
export function layerTargets(store: EditorStore | null): MentionTarget[] {
  if (!store) return []
  const out: MentionTarget[] = []
  for (const section of store.graph.getChildren(store.state.currentPageId)) {
    for (const node of store.graph.getChildren(section.id)) {
      if (/\s/.test(node.name)) continue
      out.push({ kind: 'layer', name: node.name, nodeId: node.id, type: node.type })
    }
  }
  return out
}

/** A person `@` can name: someone on the document, or you. */
export interface MentionMember {
  name: string
  color: string
  you: boolean
}

/**
 * Everyone `@` can name: agents first, then members. Layers are not named this way: a message
 * takes the layers selected when it is sent. Without `members`, the mock's people.
 */
export function mentionTargets(
  _store?: EditorStore | null,
  members: readonly MentionMember[] = MEMBERS.map((m) => ({
    name: m.name,
    color: m.color,
    you: 'you' in m
  }))
): MentionTarget[] {
  return [
    ...Object.values(AGENTS).map((agent): MentionTarget => ({
      kind: 'agent',
      name: agent.name,
      agent
    })),
    ...members.map((m): MentionTarget => ({ kind: 'member', ...m }))
  ]
}

/** The targets whose name starts with `query`, then those containing it. */
export function suggestMentions(
  targets: MentionTarget[],
  query: string,
  limit = 8
): MentionTarget[] {
  const q = query.toLowerCase()
  const starts = targets.filter((t) => t.name.toLowerCase().startsWith(q))
  const contains = targets.filter((t) => !starts.includes(t) && t.name.toLowerCase().includes(q))
  const order = { agent: 0, member: 1, layer: 2 }
  // Grouped by kind for the list's headings; within a kind, prefix matches first.
  return [...starts, ...contains].slice(0, limit).toSorted((a, b) => order[a.kind] - order[b.kind])
}

/** Text split into plain runs and mentions of known targets; unknown `@words` stay text. */
export function splitMentions(text: string, targets: MentionTarget[]): MentionSegment[] {
  const byName = new Map(targets.map((t) => [t.name, t]))
  const segments: MentionSegment[] = []
  let last = 0
  for (const match of text.matchAll(/(^|[\s(（「])@([^\s@()（）「」、。,.]+)/g)) {
    const name = match[2]
    const target = byName.get(name)
    if (!target) continue
    const start = (match.index ?? 0) + match[1].length
    if (start > last) segments.push({ text: text.slice(last, start) })
    segments.push({ text: `@${name}`, target })
    last = start + name.length + 1
  }
  if (last < text.length) segments.push({ text: text.slice(last) })
  return segments
}

/** The `@query` (people) or `#query` (comments) being typed right before the caret, if any. */
export function mentionQuery(
  text: string,
  caret: number
): { query: string; start: number; sigil: '@' | '#' } | null {
  const match = /(?:^|[\s(（「])([@#])([^\s@#()（）「」、。,.]*)$/.exec(text.slice(0, caret))
  if (!match) return null
  const sigil = match[1] === '#' ? '#' : '@'
  return { query: match[2], start: caret - match[2].length - 1, sigil }
}

/** What each agent is for, shown beside it in the `@` list. */
export const AGENT_ROLES = reactive<Record<string, string>>({
  designer: 'レイアウトと見た目',
  critic: '批評とレビュー',
  animator: '動きとトランジション',
  researcher: '参考事例の調査',
  writer: '文言とコピー',
  builder: 'コードレイヤー',
  librarian: 'コンポーネントと変数',
  tester: 'アクセシビリティと検証',
  orchestrator: '分担を決めて他のエージェントに依頼'
})

/** The comment composer's `@` list in the mock: agents and members as accounts. */
export function mockMentionPeople(): { id: string; name: string; image: null }[] {
  return [
    ...Object.values(AGENTS).map((a) => ({ id: `agent-${a.name}`, name: a.name, image: null })),
    ...MEMBERS.map((m) => ({ id: `member-${m.id}`, name: m.name, image: null }))
  ]
}

/** What a comment mention's account stands for in the mock, if it is one of ours. */
export function mentionTargetForAccount(account: string): MentionTarget | null {
  if (account.startsWith('agent-')) {
    const agent = AGENTS[account.slice(6)]
    return agent ? { kind: 'agent', name: agent.name, agent } : null
  }
  if (account.startsWith('member-')) {
    const m = MEMBERS.find((x) => x.id === account.slice(7))
    return m ? { kind: 'member', name: m.name, color: m.color, you: 'you' in m } : null
  }
  return null
}
