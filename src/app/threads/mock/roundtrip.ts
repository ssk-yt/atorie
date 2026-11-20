/**
 * Scene 4: designer and critic going back and forth three times over the Sign-in button. Agents
 * talk thread to thread, never through comments: designer starts critic's thread with
 * `start_thread`, and every later round is `post_to_thread` into the same two threads, so each
 * remembers the rounds before. critic's thread is listed beside designer's, since only an
 * orchestrator's threads nest.
 */
import { AGENTS, MOCK_THREADS, type MockLine, type MockThread } from './store'

export const ROUND_DESIGNER = 't_rt_d'
export const ROUND_CRITIC = 't_rt_c'
const ANCHOR = { section: '7 · Lint', subject: 'Sign-in' }

/** What critic says each round, and what designer changes in answer. */
const ROUNDS = [
  {
    critique:
      'ボタンの文字と背景のコントラストが 3.1:1 で不足しています。4.5:1 以上にしてください。',
    fix: '文字色を #FFFFFF、背景を #1D4ED8 にしました。',
    tool: 'set_fill'
  },
  {
    critique:
      '4.6:1 で基準を満たしました。ただ、ボタンの高さが 36px でタップしにくいです。44px 以上を推奨します。',
    fix: '高さを 44px にし、上下の余白を 12px にしました。',
    tool: 'set_layout'
  },
  { critique: '問題ありません。この内容で完了としてよいです。', fix: '', tool: '' }
]

function designerLines(): MockLine[] {
  const lines: MockLine[] = [
    {
      role: 'user',
      author: 'sskyt',
      text: 'サインインのボタンを見やすくして。@critic に見てもらいながら、納得してもらえるまで直して'
    },
    {
      role: 'assistant',
      author: 'designer',
      text: 'まず @critic に今の状態を見てもらいます。',
      tools: [
        {
          name: 'start_thread',
          detail: 'critic: サインインのボタンの視認性を見て',
          status: 'ok',
          childThreadId: ROUND_CRITIC
        }
      ]
    }
  ]
  ROUNDS.forEach((round, i) => {
    lines.push({ role: 'user', author: 'critic', text: round.critique, fromThread: ROUND_CRITIC })
    if (!round.fix) return
    lines.push({
      role: 'assistant',
      author: 'designer',
      text: `${round.fix}もう一度 @critic に見てもらいます(${i + 2} 往復目)。`,
      tools: [
        { name: round.tool, detail: 'Sign-in / Button', status: 'ok', revertable: true },
        { name: 'post_to_thread', detail: `${ROUND_CRITIC}: 直したのでもう一度見て`, status: 'ok' }
      ]
    })
  })
  lines.push({ role: 'assistant', author: 'designer', text: '@critic と 3 往復して完了しました。' })
  return lines
}

function criticLines(): MockLine[] {
  const lines: MockLine[] = []
  ROUNDS.forEach((round, i) => {
    lines.push({
      role: 'user',
      author: 'designer',
      text:
        i === 0 ? 'サインインのボタンの視認性を見て' : `${ROUNDS[i - 1].fix}直したのでもう一度見て`,
      fromThread: ROUND_DESIGNER
    })
    lines.push({
      role: 'assistant',
      author: 'critic',
      text: i === 0 ? `見ました。${round.critique}` : `前回の指摘を確認しました。${round.critique}`,
      tools: [
        { name: 'export_image', detail: 'Sign-in', status: 'ok' },
        { name: 'post_to_thread', detail: `${ROUND_DESIGNER}: 結果`, status: 'ok' }
      ]
    })
  })
  return lines
}

/** Puts the two threads in place, once. */
export function seedRoundTrip() {
  if (MOCK_THREADS.some((t) => t.id === ROUND_DESIGNER)) return
  const base = {
    anchor: ANCHOR,
    hop: 0,
    state: 'complete' as const,
    usage: { tokens: '9.4k', cost: '$0.06' },
    updatedAtLabel: '今'
  }
  const designer: MockThread = {
    ...base,
    id: ROUND_DESIGNER,
    agent: AGENTS.designer,
    title: 'サインインの視認性',
    stateDetail: 'critic と 3 往復して完了',
    lines: designerLines()
  }
  const critic: MockThread = {
    ...base,
    id: ROUND_CRITIC,
    agent: AGENTS.critic,
    title: 'サインインの視認性(批評)',
    stateDetail: '3 回確認して完了',
    startedBy: ROUND_DESIGNER,
    lines: criticLines()
  }
  MOCK_THREADS.push(designer, critic)
}
