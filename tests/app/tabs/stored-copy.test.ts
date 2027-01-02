import { expect, test } from 'bun:test'

import type { StorageDocument } from '@/app/integrations/storage'
import { createMemoryLocalCanvasStore } from '@/app/storage/local-store'
import { localCopyIsCurrent } from '@/app/tabs/open/storage'

const WHERE = { providerId: 'test-provider', id: 'doc', name: 'Doc' }

/** What this device keeps of the document, downloaded as revision `r1`. */
async function downloaded() {
  const store = createMemoryLocalCanvasStore()
  const figBytes = new Uint8Array([1])
  await store.writeCanvas({ ...WHERE, figBytes, remoteRevision: 'r1', syncStatus: 'synced' })
  return {
    store,
    async opensHere(revision: string) {
      const copy = await store.getMeta('doc')
      if (!copy) throw new Error('Expected a copy')
      return localCopyIsCurrent(copy, { id: 'doc', name: 'Doc', revision } as StorageDocument)
    }
  }
}

test('a copy opens in place of the stored file only while its bytes are that revision', async () => {
  const { store, opensHere } = await downloaded()
  expect(await opensHere('r1')).toBe(true)
  expect(await opensHere('r2')).toBe(false)
  // A room's saver builds on the latest revision before this device has its bytes.
  await store.updateMeta('doc', { remoteRevision: 'r2' })
  expect(await opensHere('r2')).toBe(false)
})

test('a copy edited here opens whatever is stored, and its bytes are no revision', async () => {
  const { store, opensHere } = await downloaded()
  await store.writeCanvas({ ...WHERE, figBytes: new Uint8Array([2]) })
  expect(await opensHere('r9')).toBe(true)
  expect(await store.getMeta('doc')).toMatchObject({ remoteRevision: 'r1', figRevision: null })
})
