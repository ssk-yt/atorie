import { expect, test } from 'bun:test'

import * as Y from 'yjs'

import { expectDefined } from '@open-pencil/test-support/assert'

import { settleGraphSync, withSyncedStores } from '#tests/helpers/collab/synced-stores'

test('a layer deleted in the room stays deleted when a tab loads it from an older file', async () => {
  await withSyncedStores(
    async ({ hostStore, peerStore, hostSync, hostDoc, peerDoc }) => {
      const { graph } = hostStore
      const page = expectDefined(graph.getPages()[0], 'first page').id
      for (const id of ['rect:kept', 'rect:deleted']) graph.createNode('RECTANGLE', page, { id })
      hostSync.syncAllNodesToYjs()
      graph.deleteNode('rect:deleted')
      await settleGraphSync()

      // The room as the relay stores it and hands it on.
      Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(hostDoc))
      const peer = peerStore.graph
      peer.applyImportedStateDuring(() => {
        for (const id of ['rect:deleted', 'rect:unseen']) peer.createNode('RECTANGLE', page, { id })
      })
      await settleGraphSync()

      const nodes = peerDoc.getMap<Y.Map<unknown>>('nodes')
      expect(nodes.has('rect:deleted')).toBe(false)
      expect(peer.getNode('rect:deleted')).toBeUndefined()
      // One the room never held is the file's alone: nobody had its page loaded yet.
      expect(nodes.has('rect:unseen')).toBe(true)
    },
    { connectImmediately: false, bindGraphEvents: true }
  )
})
