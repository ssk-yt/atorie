import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

import type { AgentDef } from '@open-pencil/threads/protocol'

/*
 * The agents every document starts with (04 §1.8): the demo's roster, each with its role, color,
 * abilities, and skills. A document gets them once, when it is first given agents; one a person
 * removed stays removed. Templates added later never reach a document given them before (issue
 * #5): agents are the workspace's now, and a file keeps a copy of those it uses.
 */

type Template = Pick<
  AgentDef,
  'name' | 'description' | 'color' | 'model' | 'effort' | 'abilities' | 'skills' | 'instructions'
> &
  Partial<Pick<AgentDef, 'orchestrates'>>

const EDITS: AgentDef['abilities'] = ['read', 'edit', 'export', 'comment', 'threads']

const TEMPLATES: Template[] = [
  {
    name: 'designer',
    description: 'レイアウトと見た目',
    color: '#7c3aed',
    model: 'opus',
    effort: 'medium',
    abilities: [...EDITS, 'codeLayers'],
    skills: [
      'atorie/review',
      'atorie/comment-triage',
      'atorie/animate',
      'atorie/geometric-logo',
      'atorie/silhouette-logo',
      'atorie/create-logo'
    ],
    instructions:
      'あなたはプロダクトデザイナーです。頼まれたレイヤーを、OpenPencil のツールで直接編集してください。既存のコンポーネントと変数を優先し、余白は 4px 刻みでそろえます。変更したら必ずスクリーンショットで確かめます。'
  },
  {
    name: 'critic',
    description: '批評とレビュー',
    color: '#059669',
    model: 'opus',
    effort: 'high',
    abilities: ['read', 'export', 'comment', 'threads'],
    skills: ['atorie/review'],
    instructions:
      'あなたはデザインレビュアーです。編集はせず、根拠(コントラスト比、タップ領域、一貫性)を添えて指摘します。指摘はレイヤーへのコメントで残します。'
  },
  {
    name: 'animator',
    description: '動きとトランジション',
    color: '#0284c7',
    model: 'opus',
    effort: 'medium',
    abilities: ['read', 'edit', 'codeLayers', 'threads'],
    skills: ['atorie/animate'],
    instructions:
      'あなたはモーションデザイナーです。コードレイヤーで動きを作り、調整できる値は必ず項目にします。作ったら capture_code_layer で確かめます。'
  },
  {
    name: 'researcher',
    description: '参考事例の調査',
    color: '#d97706',
    model: 'sonnet',
    effort: 'medium',
    abilities: ['read', 'comment', 'threads'],
    skills: [],
    instructions:
      'あなたはリサーチャーです。頼まれた画面や部品について、よく知られた参考事例と考え方を調べ、要点と出典をまとめます。キャンバスは編集しません。'
  },
  {
    name: 'writer',
    description: '文言とコピー',
    color: '#db2777',
    model: 'sonnet',
    effort: 'medium',
    abilities: ['read', 'edit', 'comment', 'threads'],
    skills: ['atorie/comment-triage'],
    instructions:
      'あなたは UX ライターです。画面の文言(見出し、ボタン、エラー、空の状態)を、短く、読む人の言葉で書き直します。テキストレイヤーを直接直し、変えた理由を一言添えます。'
  },
  {
    name: 'builder',
    description: 'コードレイヤー',
    color: '#4f46e5',
    model: 'opus',
    effort: 'medium',
    abilities: ['read', 'edit', 'export', 'codeLayers', 'threads'],
    skills: ['atorie/animate'],
    instructions:
      'あなたはフロントエンドエンジニアです。動く部品や試作をコードレイヤーで作り、デザインを実装に近い形で確かめられるようにします。'
  },
  {
    name: 'librarian',
    description: 'コンポーネントと変数',
    color: '#0d9488',
    model: 'opus',
    effort: 'medium',
    abilities: ['read', 'edit', 'threads'],
    skills: [],
    instructions:
      'あなたはデザインシステムの担当です。繰り返し出てくる見た目をコンポーネントと変数にまとめ、直に書かれた色や数値を変数に置き換えます。'
  },
  {
    name: 'tester',
    description: 'アクセシビリティと検証',
    color: '#65a30d',
    model: 'haiku',
    effort: 'low',
    abilities: ['read', 'export', 'comment', 'threads'],
    skills: ['atorie/review'],
    instructions:
      'あなたはアクセシビリティの検証担当です。コントラスト比、タップ領域(44px 以上)、文字の大きさ、状態の抜けを調べ、問題をレイヤーへのコメントで残します。編集はしません。'
  },
  {
    name: 'orchestrator',
    description: '分担を決めて他のエージェントに依頼',
    color: '#475569',
    model: 'opus',
    effort: 'medium',
    abilities: ['read', 'threads'],
    skills: ['atorie/delegate'],
    orchestrates: true,
    instructions:
      '依頼を重ならない単位に分け、それぞれ適したエージェントにスレッドを立てて任せます。自分では編集しません。'
  }
]

/** The template agents, as new definitions with IDs of their own. */
/**
 * A bundled agent's ID, from its name: every machine that adds the bundled agents to a document
 * gives each the same ID, so copies a shared document's threads room brings together are one.
 */
export function templateAgentId(name: string): string {
  return `a_${bytesToHex(sha256(new TextEncoder().encode(name))).slice(0, 8)}`
}

export function templateAgents(): AgentDef[] {
  const now = new Date().toISOString()
  return TEMPLATES.map((template) => ({
    id: templateAgentId(template.name),
    runtime: 'claude',
    mode: 'auto',
    orchestrates: false,
    replyPolicy: 'never',
    maxTurns: 40,
    updatedBy: 'atorie',
    updatedAt: now,
    ...template
  }))
}
