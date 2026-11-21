import type { Script, ScriptStep } from './scripted'
import type { SessionEntry } from './types'

const PASSPHRASE = /合言葉は「([^」]+)」/
/** The thread a message from another thread came from (`composeMessage`'s first line). */
const SENDER = /in thread (t_[0-9a-f]{16})/

/** What the stand-in does with other threads: asks one for a review, answers, or plays ping-pong. */
function relaySteps(prompt: string): ScriptStep[] | null {
  const sender = SENDER.exec(prompt)?.[1]
  const post = (text: string): ScriptStep => ({
    tool: 'mcp__openpencil__post_to_thread',
    input: { id: sender, text },
    live: true
  })
  const start = (text: string): ScriptStep => ({
    tool: 'mcp__openpencil__start_thread',
    input: { agent: 'designer', anchors: [], prompt: text },
    live: true
  })
  if (sender && prompt.includes('ピンポン'))
    return [post('ピンポン'), { say: 'ピンポンを返しました。' }]
  if (sender && prompt.includes('見てください'))
    return [post('見ました: よいです'), { say: '返しました。' }]
  if (prompt.includes('ピンポンして')) return [start('ピンポン'), { say: 'ピンポンを始めました。' }]
  if (prompt.includes('見てもらって'))
    return [start('見てください: ボタン'), { say: '頼みました。' }]
  return null
}

function textOf(entry: SessionEntry): string {
  const message: unknown = Reflect.get(entry, 'message')
  const content: unknown =
    typeof message === 'object' && message !== null ? Reflect.get(message, 'content') : undefined
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block: unknown) =>
      typeof block === 'object' && block !== null ? String(Reflect.get(block, 'text') ?? '') : ''
    )
    .join('')
}

/**
 * The stand-in agent the browser tests run (`OPENFIGMA_THREADS_RUNNER=scripted`): it looks at the
 * selection, says what it got, and answers a passphrase given earlier in the thread, so a test can
 * tell that the conversation resumed through the shared transcript. A prompt that says `eval`
 * calls it, which asks for permission; one that asks for a box (四角を作って) makes one for real.
 */
export const echoScript: Script = (prompt, history) => {
  const remembered = history
    .map(textOf)
    .map((text) => PASSPHRASE.exec(text)?.[1])
    .findLast(Boolean)
  if (prompt.includes('合言葉は何'))
    return [{ say: remembered ? `合言葉は「${remembered}」です。` : '合言葉は聞いていません。' }]
  // `eval` is asked for in every mode, so this shows the permission box.
  if (prompt.includes('eval'))
    return [
      {
        tool: 'mcp__openpencil__eval',
        input: { code: 'return figma.currentPage.name' },
        result: '"Page 1"'
      },
      { say: 'eval の呼び出しが終わりました。' }
    ]
  const relay = relaySteps(prompt)
  if (relay) return relay
  // A real edit through the MCP server, which undoing the exchange takes back.
  if (prompt.includes('四角を作って'))
    return [
      {
        tool: 'mcp__openpencil__create_shape',
        input: { type: 'RECTANGLE', x: 40, y: 40, width: 120, height: 80, name: 'Scripted box' },
        live: true
      },
      { say: '四角を作りました。' }
    ]
  return [
    { tool: 'mcp__openpencil__get_selection', input: {}, result: '[]' },
    { say: `受け取りました: ${prompt}` }
  ]
}
