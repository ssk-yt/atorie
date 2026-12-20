import { describe, expect, test } from 'bun:test'

import type * as Y from 'yjs'

import { bindCollabGraphEvents } from '@open-pencil/collab'
import { expectDefined, getNodeOrThrow } from '@open-pencil/test-support/assert'

import { collabEditor } from '@/app/collab/editor'

import { settleGraphSync, withSyncedStores } from '#tests/helpers/collab/synced-stores'

describe('collab graph binding', () => {
  test('an edit made just before leaving still reaches the room', async () => {
    await withSyncedStores(async (stores) => {
      const { hostStore, peerStore, hostSync, hostDoc } = stores
      hostSync.syncAllNodesToYjs()
      await settleGraphSync()
      const unbind = bindCollabGraphEvents({
        editor: collabEditor(hostStore),
        getYdoc: () => hostDoc,
        getYnodes: () => hostDoc.getMap<Y.Map<unknown>>('nodes'),
        getSuppressGraphSync: () => stores.hostSuppressGraphSync,
        syncLocalEdit: hostSync.syncLocalEdit
      })
      const pageId = expectDefined(hostStore.graph.getPages()[0], 'first page').id
      hostStore.graph.createNode('RECTANGLE', pageId, { id: 'rect:1' })
      // Leaving before the edit's batch is written, as disconnecting can.
      unbind()
      await settleGraphSync()
      expect(getNodeOrThrow(peerStore.graph, 'rect:1').parentId).toBe(pageId)
    })
  })

  test('what a tab loads from its file is no edit, unless the room lacks the layer', async () => {
    await withSyncedStores(
      async ({ hostStore, hostSync, hostDoc }) => {
        const { graph } = hostStore
        const pageId = expectDefined(graph.getPages()[0], 'first page').id
        graph.createNode('TEXT', pageId, { id: 'text:held', text: 'Held' })
        hostSync.syncAllNodesToYjs()
        await settleGraphSync()
        const nodes = hostDoc.getMap<Y.Map<unknown>>('nodes')
        let updates = 0
        hostDoc.on('update', () => updates++)

        // The page's layers arrive again and are laid out once its fonts do.
        graph.applyImportedStateDuring(() => graph.updateNode('text:held', { text: 'From file' }))
        graph.applyDerivedLayoutDuring(() => graph.updateNode('text:held', { width: 321 }))
        await settleGraphSync()
        expect(updates).toBe(0)

        // A page nobody had loaded when the document was shared.
        graph.applyImportedStateDuring(() =>
          graph.createNode('TEXT', pageId, { id: 'text:later', text: 'Later' })
        )
        await settleGraphSync()
        expect(nodes.get('text:later')?.get('text')).toBe('Later')

        // An edit made while the layer loads is still an edit.
        graph.applyImportedStateDuring(() => graph.updateNode('text:held', { x: 5 }))
        graph.updateNode('text:held', { name: 'Edited' })
        graph.applyDerivedLayoutDuring(() => graph.updateNode('text:held', { width: 322 }))
        await settleGraphSync()
        expect(nodes.get('text:held')?.get('name')).toBe('Edited')
      },
      { bindGraphEvents: true }
    )
  })

  test('joining sends what was drawn while the room loaded, not the file it was drawn on', async () => {
    await withSyncedStores(
      async ({ hostStore, hostSync, hostDoc }) => {
        const { graph } = hostStore
        const pageId = expectDefined(graph.getPages()[0], 'first page').id
        graph.applyImportedStateDuring(() =>
          graph.createNode('TEXT', pageId, { id: 'text:file', text: 'From file' })
        )
        graph.createNode('RECTANGLE', pageId, { id: 'rect:drawn' })
        await settleGraphSync()
        const nodes = hostDoc.getMap<Y.Map<unknown>>('nodes')
        expect(nodes.size).toBe(0)

        hostDoc.getMap('meta').set('root', graph.rootId)
        hostSync.syncHeldBackEdits()
        expect([...nodes.keys()]).toEqual(['rect:drawn'])
      },
      { bindGraphEvents: true }
    )
  })
})
