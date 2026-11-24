import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import { SceneGraph } from '@open-pencil/scene-graph'
import { asDouble } from '@open-pencil/test-support/doubles'

import type { EditorStore } from '@/app/editor/active-store'
import type { StorageDocumentBinding } from '@/app/integrations/storage/types'
import { tellThreadsAboutCloud } from '@/app/threads/live/access'
import { claimThreads, homeOf } from '@/app/threads/live/home'
import { threadsRoom } from '@/app/threads/live/room'

const viewed = new Set<unknown>()
tellThreadsAboutCloud({
  isCloudBinding: (binding) => binding?.providerId === 'cloud',
  viewsCloudDocument: (store) => viewed.has(store),
  viewerReadsThreads: () => true,
  joinThreadsRoom: async () => null,
  inbox: () => null,
  saveVersion: async () => undefined
})

function tab(binding: StorageDocumentBinding | null): EditorStore {
  return asDouble<EditorStore>({ graph: new SceneGraph(), getStorageBinding: () => binding })
}

async function room() {
  const opened = threadsRoom('d_0123456789abcdef', new Y.Doc(), Promise.resolve())
  await opened.ready
  return opened
}

describe('which document a threads room belongs to (06 §2.3, §2.5)', () => {
  test('a document is named by its Cloud ID, or as a file here', () => {
    expect(homeOf(tab({ providerId: 'cloud', documentId: 'doc1' }))).toBe('cloud:doc1')
    expect(homeOf(tab(null))).toBe('local')
  })

  test('the first tab claims it, and a file moved to Cloud takes its threads along', async () => {
    const opened = await room()
    expect(await claimThreads(tab(null), opened)).toBeNull()
    expect(opened.home()).toBe('local')
    expect(await claimThreads(tab({ providerId: 'cloud', documentId: 'doc1' }), opened)).toBeNull()
    expect(opened.home()).toBe('cloud:doc1')
    expect(await claimThreads(tab({ providerId: 'cloud', documentId: 'doc1' }), opened)).toBeNull()
  })

  test('someone who only reads the threads claims nothing', async () => {
    const opened = await room()
    opened.setHome('cloud:doc1')
    const guest = tab(null)
    viewed.add(guest)
    expect(await claimThreads(guest, opened)).toBeNull()
    expect(opened.home()).toBe('cloud:doc1')
  })
})
