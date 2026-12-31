import type { Script, ScriptStep } from './scripted'
import type { SessionEntry } from './types'

const PASSPHRASE = /合言葉は「([^」]+)」/
/** The thread a message from another thread came from (`composeMessage`'s first line). */
const SENDER = /in thread (t_[0-9a-f]{16})/
/** The thread's page, as its instructions name it. */
const PAGE = /^- Page: ([^,\s]+),/m

/** What the stand-in does with other threads: asks one for a review, answers, or plays ping-pong. */
function relaySteps(prompt: string, instructions: string): ScriptStep[] | null {
  const sender = SENDER.exec(prompt)?.[1]
  const post = (text: string): ScriptStep => ({
    tool: 'mcp__openpencil__post_to_thread',
    input: { id: sender, text },
    live: true
  })
  const start = (text: string): ScriptStep => ({
    tool: 'mcp__openpencil__start_thread',
    input: {
      agent: 'designer',
      anchors: [],
      page: PAGE.exec(instructions)?.[1] ?? '',
      prompt: text
    },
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
 * The stand-in agent the browser tests run (`ATORIE_THREADS_RUNNER=scripted`): it looks at the
 * selection, says what it got, and answers a passphrase given earlier in the thread, so a test can
 * tell that the conversation resumed through the shared transcript. A prompt that says `eval`
 * calls it, which asks for permission; one that asks for a box (四角を作って) makes one for real.
 */
export const echoScript: Script = (prompt, history, instructions) => {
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
  // A web page, on a machine with no browser yet (`scripted-browser.ts`).
  if (prompt.includes('example.com'))
    return [
      {
        tool: 'mcp__browser__agent_browser_open',
        input: { url: 'https://example.com' },
        result: 'Example Domain'
      },
      { say: 'ページを見ました。' }
    ]
  const relay = relaySteps(prompt, instructions)
  if (relay) return relay
  // Its message is taken in, and nothing of its reply shows for a while.
  if (prompt.includes('じっくり考えて')) return [{ thinkMs: 20_000 }, { say: '考えました。' }]
  // At work, a call of its shown, for a while before it is done.
  if (prompt.includes('ゆっくり作業して'))
    return [
      { tool: 'mcp__openpencil__get_selection', input: {}, result: '[]' },
      { thinkMs: 6_000 },
      { say: 'ゆっくり終わりました。' }
    ]
  // A reply that streams in for some seconds, longer than its window.
  if (prompt.includes('長く説明して'))
    return [{ say: Array.from({ length: 150 }, (_, at) => `${at + 1} 行目です。\n\n`).join('') }]
  // As at a usage limit: the run ends with an error.
  if (prompt.includes('失敗して')) return [{ thinkMs: 1_500 }, { fail: 'usage limit' }]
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
  // Room for a wide screen, which its window moves beside.
  if (prompt.includes('場所を取って'))
    return [
      { tool: 'mcp__openpencil__place_thread', input: { width: 1440, height: 900 }, live: true },
      { say: '場所を取りました。' }
    ]
  // A screen written over a few seconds, which the canvas draws meanwhile, then made.
  if (prompt.includes('画面を作って'))
    return [
      { tool: 'mcp__openpencil__render', input: { x: 40, y: 40, jsx: SCREEN_JSX }, live: true },
      { say: '画面を作りました。' }
    ]
  const animation = animationSteps(prompt)
  if (animation) return animation
  return [
    { tool: 'mcp__openpencil__get_selection', input: {}, result: '[]' },
    { say: `受け取りました: ${prompt}` }
  ]
}

const SCREEN_JSX = `<Frame name="Drafted screen" w={320} flex="col" gap={12} p={20} bg="#FFFFFF" rounded={16}>
  <Text name="Heading" size={22} weight="bold" color="#111827">Settings</Text>
${['Account', 'Notifications', 'Privacy', 'Appearance', 'Language', 'Help']
  .map(
    (label) => `  <Frame name="${label} row" w="fill" flex="row" p={12} bg="#F3F4F6" rounded={10}>
    <Text size={14} color="#374151">${label}</Text>
  </Frame>`
  )
  .join('\n')}
</Frame>`

/** A card that lifts and settles, as a hover would, with its length, height, and color exposed. */
const LIFT_CODE = `<div class="card">Hover</div>
<style>
  body { display: grid; place-items: center; background: #18181b; }
  .card {
    width: 120px; height: 72px; border-radius: 14px; display: grid; place-items: center;
    background: var(--p-tint); color: #fff; font: 600 14px system-ui;
    box-shadow: 0 2px 6px #0004;
    animation: lift calc(var(--p-duration) * 1ms) ease-in-out infinite alternate;
  }
  @keyframes lift {
    to { translate: 0 calc(var(--p-lift) * -1px); box-shadow: 0 calc(var(--p-lift) * 1.5px) calc(var(--p-lift) * 2px) #0006; }
  }
</style>`

const LIFT_SCHEMA = {
  type: 'object',
  properties: {
    duration: {
      type: 'number',
      minimum: 200,
      maximum: 3000,
      multipleOf: 50,
      default: 900,
      'x-ui': { label: '長さ', unit: 'ms' }
    },
    lift: {
      type: 'number',
      minimum: 0,
      maximum: 40,
      multipleOf: 1,
      default: 10,
      'x-ui': { label: '浮かせる高さ', unit: 'px' }
    },
    tint: { type: 'string', format: 'color', default: '#7c3aed', 'x-ui': { label: '色' } }
  }
}

/**
 * Code layers made for real (fork, 07 §8): asked to lift something on hover (浮かせて), the agent
 * makes a code layer that does; asked for one that breaks (壊れたアニメ), its code throws, and
 * the runtime contract refuses it.
 */
function animationSteps(prompt: string): ScriptStep[] | null {
  if (prompt.includes('浮かせて'))
    return [
      {
        tool: 'mcp__openpencil__create_code_layer',
        input: {
          name: 'Hover lift',
          x: 400,
          y: 40,
          width: 220,
          height: 220,
          code: LIFT_CODE,
          params_schema: LIFT_SCHEMA
        },
        live: true
      },
      { say: 'ホバーで浮くアニメーションを作りました。項目は 長さ・浮かせる高さ・色 です。' }
    ]
  if (prompt.includes('壊れたアニメ'))
    return [
      {
        tool: 'mcp__openpencil__create_code_layer',
        input: {
          name: 'Broken',
          x: 400,
          y: 300,
          width: 120,
          height: 120,
          code: '<script>throw new Error("boom")</script>',
          params_schema: { type: 'object', properties: {} }
        },
        live: true
      },
      { say: 'コードが動かなかったので、レイヤーは作られませんでした。' }
    ]
  return null
}
