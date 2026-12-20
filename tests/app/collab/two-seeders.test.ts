import { expect, test } from 'bun:test'

import * as Y from 'yjs'

import { parseFigFile } from '@open-pencil/core/io/formats/fig'
import { initCodec } from '@open-pencil/kiwi/fig/codec'
import { repoPath } from '@open-pencil/test-support/paths'

import { settleGraphSync, withSyncedStores } from '#tests/helpers/collab/synced-stores'

test('two tabs that fill an empty room at once end up with the same document', async () => {
  await initCodec()
  const bytes = await Bun.file(repoPath('public/demo.fig')).arrayBuffer()
  await withSyncedStores(
    async ({ hostStore, peerStore, hostSync, peerSync, hostDoc, peerDoc }) => {
      hostStore.replaceGraph(await parseFigFile(bytes.slice(0)))
      peerStore.replaceGraph(await parseFigFile(bytes.slice(0)))
      hostSync.syncAllNodesToYjs()
      peerSync.syncAllNodesToYjs()
      const fromHost = Y.encodeStateAsUpdate(hostDoc)
      Y.applyUpdate(hostDoc, Y.encodeStateAsUpdate(peerDoc))
      Y.applyUpdate(peerDoc, fromHost)
      await settleGraphSync()
      const describe = (store: typeof hostStore) =>
        new Map(
          [...store.graph.getAllNodes()].map((node) => {
            const { source, textPicture: _picture, ...rest } = node
            const { editedFields: _edited, ...kept } = source
            const plain = (_: string, value: unknown) =>
              value instanceof Map || value instanceof Set ? [...value] : value
            return [node.id, JSON.stringify({ ...rest, source: kept }, plain)]
          })
        )
      const [host, peer] = [describe(hostStore), describe(peerStore)]
      const differing = [...host].filter(([id, value]) => peer.get(id) !== value).map(([id]) => id)
      expect(peer.size).toBe(host.size)
      expect(differing).toEqual([])
    },
    { connectImmediately: false, fromStoredFile: true }
  )
})
