/**
 * Scene 7: a run on mika's machine, arriving line by line as the shared transcript syncs. You
 * watch it; sending is refused until it ends, then your message runs on your own machine.
 */
import { mockUI, threadById, type MockToolCall } from './store'

export const REMOTE_THREAD = 't_lock'

/** One step of mika's run arriving every so often, as the sync would bring it. */
const STEP_MS = 6000

const STEPS: { text: string; tool?: MockToolCall }[] = [
  {
    text: ' Primary の hover を作りました。',
    tool: {
      name: 'set_opacity',
      detail: 'disabled: 100% → 40%',
      nodeLabel: 'Primary',
      status: 'running'
    }
  },
  {
    text: ' disabled も足しました。次は Secondary です。',
    tool: {
      name: 'set_stroke',
      detail: 'hover: 1px → 1.5px',
      nodeLabel: 'Secondary',
      status: 'running'
    }
  },
  {
    text: ' Secondary は線を太くして hover を示します。',
    tool: { name: 'export_image', detail: '', nodeLabel: 'Controls', status: 'running' }
  },
  { text: ' スクリーンショットで確かめました。4 つの状態がそろっています。' }
]

const ORIGINAL = {
  text: 'Primary から順に、hover は明度を 8% 上げ、disabled は不透明度 40% にします。',
  tools: 2
}

let timer: ReturnType<typeof setTimeout> | null = null

export function stopRemoteRun() {
  if (timer) clearTimeout(timer)
  timer = null
}

export function playRemoteRun() {
  stopRemoteRun()
  const thread = threadById(REMOTE_THREAD)
  if (!thread) return
  // Fresh each time: mika's run from its first reply.
  thread.lines = thread.lines.slice(0, 2)
  const reply = thread.lines[1]
  reply.text = ORIGINAL.text
  reply.streaming = true
  reply.tools = (reply.tools ?? []).slice(0, ORIGINAL.tools)
  const last = reply.tools.at(-1)
  if (last) last.status = 'running'
  thread.state = 'active'
  thread.stateDetail = 'mika のマシンで実行中'
  mockUI.lockRefused = null
  let i = 0
  const next = () => {
    const step = STEPS[i++]
    for (const tool of reply.tools ?? []) tool.status = 'ok'
    reply.text += step.text
    if (step.tool) reply.tools?.push({ ...step.tool })
    if (i < STEPS.length) {
      timer = setTimeout(next, STEP_MS)
      return
    }
    // The run ends: the lock is free, and your next message runs on your machine.
    reply.streaming = false
    thread.state = 'complete'
    thread.stateDetail = 'mika のマシンで完了'
    timer = null
  }
  timer = setTimeout(next, STEP_MS)
}
