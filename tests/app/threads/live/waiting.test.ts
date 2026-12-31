import { beforeEach, describe, expect, test } from 'bun:test'

import { createEditorStore } from '@/app/editor/session/create'
import {
  addWaiting,
  holdWaiting,
  keptLines,
  releaseWaiting,
  restoreWaiting,
  takeWaiting,
  waitingLines
} from '@/app/threads/live/waiting'
import { mustWait, sendOrWait, sendWaitingNow } from '@/app/threads/live/waiting-send'
import { mockUI, newThread } from '@/app/threads/mock/store'

const THREAD = 't_0123456789abcdef'
const message = (text: string, now = false) => ({
  author: 'you',
  draft: { text, attachments: [], comments: [], excludedLayers: [] },
  layers: [{ id: '1:2', name: 'Button' }],
  now
})
const words = () => waitingLines.get(THREAD)?.messages.map(({ draft }) => draft.text) ?? []

const store = new Map<string, string>()
const storage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key)
}

beforeEach(() => {
  waitingLines.clear()
  store.clear()
  keptLines(storage)
})

describe('messages waiting behind a run (05 §5.6)', () => {
  test('keep their order, with one sent at once first', () => {
    addWaiting(THREAD, message('one'))
    addWaiting(THREAD, message('two'))
    addWaiting(THREAD, message('now', true), 0)
    expect(words()).toEqual(['now', 'one', 'two'])
    const [first] = waitingLines.get(THREAD)?.messages ?? []
    expect(takeWaiting(THREAD, first.id)?.draft.text).toBe('now')
    expect(takeWaiting(THREAD, first.id)).toBeNull()
    expect(words()).toEqual(['one', 'two'])
  })

  test('stopping the run holds them, and none stops a run any more', () => {
    addWaiting(THREAD, message('now', true))
    holdWaiting(THREAD)
    expect(waitingLines.get(THREAD)?.held).toBe(true)
    expect(waitingLines.get(THREAD)?.messages.some(({ now }) => now)).toBe(false)
    releaseWaiting(THREAD)
    expect(waitingLines.get(THREAD)?.held).toBe(false)
  })

  test('a page loaded again finds them held, and those sent are gone', () => {
    addWaiting(THREAD, message('one'))
    addWaiting(THREAD, message('two'))
    takeWaiting(THREAD, waitingLines.get(THREAD)?.messages[0].id ?? 0)
    waitingLines.clear()
    keptLines(storage)
    restoreWaiting(THREAD)
    expect(words()).toEqual(['two'])
    expect(waitingLines.get(THREAD)?.held).toBe(true)
    takeWaiting(THREAD, waitingLines.get(THREAD)?.messages[0].id ?? 0)
    expect(waitingLines.has(THREAD)).toBe(false)
    keptLines(storage)
    restoreWaiting(THREAD)
    expect(waitingLines.has(THREAD)).toBe(false)
  })
})

test('a message to a thread another machine runs waits in line, and never stops that run', () => {
  const editor = createEditorStore()
  const thread = newThread(null, null)
  thread.state = 'active'
  thread.runner = { user: 'mika', mine: false }
  const line = () => waitingLines.get(thread.id)?.messages ?? []
  const write = (text: string, now: boolean) => {
    mockUI.drafts.set(thread.id, message(text).draft)
    sendOrWait(editor, thread, { author: 'you', layers: [], now })
  }
  expect(mustWait(thread)).toBe(true)
  write('go on', false)
  write('hurry', true)
  expect(mockUI.drafts.has(thread.id)).toBe(false)
  expect(line().map(({ draft }) => draft.text)).toEqual(['go on', 'hurry'])
  sendWaitingNow(editor, thread, line()[1].id)
  expect(line().map(({ draft }) => draft.text)).toEqual(['hurry', 'go on'])
  expect(line().some(({ now }) => now)).toBe(false)
  for (const { id } of line()) takeWaiting(thread.id, id)
  editor.dispose()
})
