import { afterEach, describe, expect, jest, test } from 'bun:test'

import type { StorageLike } from '@vueuse/core'

import { keepLocally } from '@/app/threads/live/local'
import { unsentThreads } from '@/app/threads/live/unsent'
import { MOCK_THREADS, mockUI } from '@/app/threads/mock/store'

const DOC = 'd_0123456789abcdef'
const UNSENT = 't_00000000000000aa'

function memory(entries: Record<string, unknown> = {}) {
  const map = new Map(Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)]))
  const storage: StorageLike = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    }
  }
  return { map, storage }
}

let stop: (() => void) | null = null
afterEach(() => {
  stop?.()
  stop = null
  jest.useRealTimers()
  const index = MOCK_THREADS.findIndex((thread) => thread.id === UNSENT)
  if (index !== -1) MOCK_THREADS.splice(index, 1)
  unsentThreads.delete(UNSENT)
  mockUI.openWindows.delete(UNSENT)
  mockUI.drafts.delete(UNSENT)
})

describe('what this device keeps of a document’s threads', () => {
  test('puts back a thread not sent yet, its window and its draft', () => {
    const { storage } = memory({
      [`openfigma:${DOC}:unsent`]: [
        {
          id: UNSENT,
          agentName: 'designer',
          title: 'Hero について',
          createdAt: '2026-11-20T00:00:00Z'
        }
      ],
      [`openfigma:${DOC}:windows`]: { open: [UNSENT, 't_gone'], collapsed: [], offsets: {} },
      [`openfigma:${DOC}:drafts`]: {
        [UNSENT]: { text: '余白を広げて', comments: [], excludedLayers: [] }
      }
    })
    stop = keepLocally(DOC, storage)
    const thread = MOCK_THREADS.find((candidate) => candidate.id === UNSENT)
    expect(thread?.title).toBe('Hero について')
    expect(thread?.stateDetail).toBe('最初の指示を待っています')
    expect(unsentThreads.has(UNSENT)).toBe(true)
    expect(mockUI.openWindows.has(UNSENT)).toBe(true)
    expect(mockUI.openWindows.has('t_gone')).toBe(false)
    expect(mockUI.drafts.get(UNSENT)?.text).toBe('余白を広げて')
  })

  test('writes a change once it settles, without the files', async () => {
    jest.useFakeTimers()
    const { map, storage } = memory({
      [`openfigma:${DOC}:unsent`]: [
        { id: UNSENT, agentName: 'designer', title: 'x', createdAt: '2026-11-20T00:00:00Z' }
      ]
    })
    stop = keepLocally(DOC, storage)
    mockUI.drafts.set(UNSENT, {
      text: 'もう少し',
      attachments: [{ name: 'a.png', kind: 'image' }],
      comments: [],
      excludedLayers: []
    })
    await Promise.resolve()
    jest.advanceTimersByTime(1000)
    expect(JSON.parse(map.get(`openfigma:${DOC}:drafts`) ?? '{}')).toEqual({
      [UNSENT]: { text: 'もう少し', comments: [], excludedLayers: [] }
    })
  })

  test('ignores what it cannot read', () => {
    const { map, storage } = memory()
    map.set(`openfigma:${DOC}:unsent`, '{not json')
    map.set(`openfigma:${DOC}:windows`, JSON.stringify({ open: 'everything' }))
    const before = MOCK_THREADS.length
    stop = keepLocally(DOC, storage)
    expect(MOCK_THREADS.length).toBe(before)
  })
})
