/**
 * Agent definitions in the threads mock, with the fields of 04 §3.2 (`agents/<name>.md`): who it
 * is, how it runs, what it may use, and its instructions. The roster in the left panel shows
 * them; the editor dialog adds and changes them. In the app they are Markdown files with a
 * frontmatter, so they can be shared and kept in version control.
 */
import { reactive } from 'vue'

import type { CLIName } from '@open-pencil/threads/protocol'

import { threadsLive } from '@/app/threads/enabled'

import { AGENT_ROLES } from './mentions'
import { AGENTS } from './store'

export interface AgentDef {
  /** The ID the document's agents keep it under; names can change (04 §1.8). Absent in the mock. */
  id?: string
  name: string
  description: string
  color: string
  runtime: CLIName
  model: string
  effort: string
  mode: 'auto' | 'ask' | 'plan'
  /** OpenPencil tools it may call; `eval` and the like ask first unless listed. */
  tools: string[]
  skills: string[]
  maxTurns: number
  replyPolicy: 'never' | 'whenAsked' | 'always'
  orchestrates: boolean
  prompt: string
}

export const TOOL_GROUPS: { id: string; label: string; hint: string }[] = [
  { id: 'read', label: '読む', hint: 'レイヤーやページを読み取る(get_*、find_*)' },
  { id: 'edit', label: '編集する', hint: 'レイヤーを作る・変える・消す(set_*、create_*)' },
  { id: 'export', label: '書き出す', hint: '画像やコードを書き出す(export_*)' },
  { id: 'comment', label: 'コメント', hint: 'コメントを読む・書く・解決する' },
  { id: 'threads', label: 'スレッド', hint: '別のスレッドを立てる・送る' },
  { id: 'code', label: 'コードレイヤー', hint: 'アニメーションなどのコードレイヤーを作る' },
  { id: 'eval', label: 'スクリプト実行', hint: 'eval で任意のスクリプトを動かす(既定では毎回確認)' }
]

export const SKILLS = [
  'atorie/review',
  'atorie/comment-triage',
  'atorie/animate',
  'atorie/delegate'
]

/**
 * Effort levels each CLI takes. Claude Code's come from `claude --help` (`--effort`); Codex sets
 * `model_reasoning_effort`, and which levels a model supports depends on the model, so in the app
 * this list comes from Codex for the chosen model.
 */
export const EFFORTS: Record<AgentDef['runtime'], { value: string; label: string }[]> = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'].map((v) => ({ value: v, label: v })),
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh'].map((v) => ({ value: v, label: v })),
  agy: ['low', 'medium', 'high'].map((v) => ({ value: v, label: v }))
}

/** The runtime an agent runs on, for picking its models and efforts. */
export function runtimeOf(agentName: string): AgentDef['runtime'] {
  return agentDefs.find((a) => a.name === agentName)?.runtime ?? 'claude'
}

export const MODELS: Record<AgentDef['runtime'], string[]> = {
  claude: ['Fable 5.1', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 4.5'],
  codex: ['GPT-5.5', 'GPT-5.5 mini'],
  agy: ['Gemini 3 Pro', 'Gemini 3 Flash']
}

function preset(name: string, overrides: Partial<AgentDef>): AgentDef {
  return {
    name,
    description: AGENT_ROLES[name] ?? '',
    color: AGENTS[name]?.color ?? '#64748b',
    runtime: 'claude',
    model: 'Opus 5.5',
    effort: 'medium',
    mode: 'auto',
    tools: ['read', 'edit', 'export', 'comment', 'threads'],
    skills: ['atorie/review'],
    maxTurns: 40,
    replyPolicy: 'never',
    orchestrates: false,
    prompt: `あなたは ${name} です。${AGENT_ROLES[name] ?? ''}を担当します。`,
    ...overrides
  }
}

export const agentDefs = reactive<AgentDef[]>([
  preset('designer', {
    prompt:
      'あなたはプロダクトデザイナーです。既存のコンポーネントと変数を優先し、余白は 4px 刻みでそろえます。変更したら必ずスクリーンショットで確かめます。'
  }),
  preset('critic', {
    tools: ['read', 'export', 'comment', 'threads'],
    effort: 'high',
    prompt:
      'あなたはデザインレビュアーです。編集はせず、根拠(コントラスト比、タップ領域、一貫性)を添えて指摘します。'
  }),
  preset('animator', {
    tools: ['read', 'edit', 'code'],
    skills: ['atorie/animate'],
    prompt:
      'あなたはモーションデザイナーです。コードレイヤーで動きを作り、調整できる値は必ず項目にします。'
  }),
  preset('researcher', { tools: ['read', 'comment'], model: 'Sonnet 5.5' }),
  preset('writer', { tools: ['read', 'edit', 'comment'], model: 'Sonnet 5.5' }),
  preset('builder', {
    tools: ['read', 'edit', 'code', 'export'],
    runtime: 'codex',
    model: 'GPT-5.5'
  }),
  preset('librarian', { tools: ['read', 'edit'] }),
  preset('tester', { tools: ['read', 'export', 'comment'], model: 'Haiku 4.5', effort: 'low' }),
  preset('orchestrator', {
    tools: ['read', 'threads'],
    skills: ['atorie/delegate'],
    orchestrates: true,
    prompt:
      '依頼を重ならない単位に分け、それぞれ適したエージェントにスレッドを立てて任せます。自分では編集しません。'
  })
])

// Outside the mock the document's agents fill the list once its threads open (`live/agents.ts`);
// until then, a document has the template every document starts with.
if (threadsLive) {
  const designer = agentDefs.find((def) => def.name === 'designer')
  agentDefs.length = 0
  if (designer) agentDefs.push({ ...designer, model: 'opus' })
}

export function agentDef(name: string): AgentDef | undefined {
  return agentDefs.find((a) => a.name === name)
}

/** The editor dialog: which agent it shows, or a new one. */
/** `general` shows the dialog's General page instead of one agent. */
export const agentEditor = reactive({ open: false, name: null as string | null, general: false })

export function editAgent(name: string | null) {
  agentEditor.name = name
  agentEditor.general = false
  agentEditor.open = true
}

export function editGeneral() {
  agentEditor.general = true
  agentEditor.open = true
}

/**
 * The document's thread rules, shared with everyone who edits it (04 §1.1 threadConfig): how many
 * times agents may pass a message on without a person, which agent a new thread starts with, and
 * whether a large run saves a version first.
 */
export const threadConfig = reactive({
  maxHops: 3,
  defaultAgent: 'designer',
  versionBeforeLargeRuns: true
})

/** Saves a definition, adding it to the roster (and to mentions) when new. */
export function saveAgent(def: AgentDef, previousName: string | null) {
  const at = previousName ? agentDefs.findIndex((a) => a.name === previousName) : -1
  if (at !== -1) agentDefs.splice(at, 1, def)
  else agentDefs.push(def)
  if (previousName && previousName !== def.name) Reflect.deleteProperty(AGENTS, previousName)
  AGENTS[def.name] = { name: def.name, color: def.color }
  AGENT_ROLES[def.name] = def.description
}

export function deleteAgent(name: string) {
  const at = agentDefs.findIndex((a) => a.name === name)
  if (at !== -1) agentDefs.splice(at, 1)
}
