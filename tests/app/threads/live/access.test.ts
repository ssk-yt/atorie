import { describe, expect, test } from 'bun:test'

import { asDouble } from '@open-pencil/test-support/doubles'

import type { EditorStore } from '@/app/editor/active-store'
import { tellThreadsAboutCloud, threadsAllowedIn, threadsRunIn } from '@/app/threads/live/access'

const editing = asDouble<EditorStore>({})
const viewingShown = asDouble<EditorStore>({})
const viewingHidden = asDouble<EditorStore>({})

tellThreadsAboutCloud({
  isCloudBinding: () => true,
  viewsCloudDocument: (store) => store !== editing,
  viewerReadsThreads: (store) => store === viewingShown,
  joinThreadsRoom: async () => null,
  inbox: () => null,
  saveVersion: async () => undefined
})

describe('who sees and who directs a document’s threads (06 §2.0)', () => {
  test('editors see and direct them; viewers they are shown to only see them', () => {
    expect([editing, viewingShown, viewingHidden].map((store) => threadsAllowedIn(store))).toEqual([
      true,
      true,
      false
    ])
    expect([editing, viewingShown, viewingHidden].map((store) => threadsRunIn(store))).toEqual([
      true,
      false,
      false
    ])
    expect(threadsAllowedIn(null)).toBe(false)
  })
})
