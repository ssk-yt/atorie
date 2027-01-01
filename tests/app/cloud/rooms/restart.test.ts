import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { asDouble } from '@open-pencil/test-support/doubles'
import { fetchStub } from '@open-pencil/test-support/fetch'

import { restartCloudRoom, startCloudRoom } from '@/app/cloud/rooms/live'
import { addCloudServer, cloudServers, removeCloudServer } from '@/app/cloud/servers/store'
import { refreshCloudConnection } from '@/app/cloud/sessions/connection'
import { CLOUD_STORAGE_PROVIDER_ID } from '@/app/cloud/sessions/token'
import type { EditorStore } from '@/app/editor/session'
import { createMemoryLocalCanvasStore } from '@/app/storage/local-store'
import { resetLocalCanvasStoreForTests } from '@/app/storage/local-store/store'

import { cloudDiscoveryFixture } from '#tests/helpers/cloud/discovery'

const ORIGIN = 'https://restart.example.com'
const DOCUMENT = '7d1e2f3a-4b5c-4d6e-8f70-a1b2c3d4e5f6'
let ticketRequests = 0

beforeEach(() => {
  ticketRequests = 0
  spyOn(globalThis, 'fetch').mockImplementation(
    fetchStub(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname === '/.well-known/openpencil') {
        return Response.json(cloudDiscoveryFixture(ORIGIN))
      }
      if (url.pathname === '/api/account/status') {
        return Response.json({
          user: { userId: 'user-1', email: 'ben@example.com', name: 'Ben' },
          state: 'active'
        })
      }
      if (url.pathname === '/api/workspaces') return Response.json({ workspaces: [] })
      if (url.pathname === `/api/documents/${DOCUMENT}/collaboration-ticket`) {
        ticketRequests++
        // A refusal ends the start at once; a 404 would wait for the document's first upload.
        return Response.json({ error: { code: 'forbidden' } }, { status: 403 })
      }
      return Response.json({ error: { code: 'not_found' } }, { status: 404 })
    })
  )
})

afterEach(() => {
  resetLocalCanvasStoreForTests()
  for (const server of cloudServers.value) removeCloudServer(server.id)
})

test('a tab joins no room while it takes the restored document, then joins the new one', async () => {
  const server = await addCloudServer({ kind: 'self-hosted', url: ORIGIN })
  await refreshCloudConnection(server)
  const store = asDouble<EditorStore>({
    state: { autosaveEnabled: false },
    getStorageBinding: () => ({
      providerId: CLOUD_STORAGE_PROVIDER_ID,
      profileId: server.id,
      containerId: 'workspace',
      documentId: DOCUMENT
    }),
    setReadOnly: () => undefined
  })
  // The restored document is on its way while something else, as the watch of open tabs, starts
  // the tab's room: that would fill the new room with the document from before the restore.
  let arrive: () => void = () => undefined
  const local = createMemoryLocalCanvasStore()
  resetLocalCanvasStoreForTests({
    ...local,
    getMeta: () =>
      new Promise((resolve) => {
        arrive = () => {
          resolve(null)
          resetLocalCanvasStoreForTests(local)
        }
      })
  })
  const restarting = restartCloudRoom(store)
  await startCloudRoom(store)
  expect(ticketRequests).toBe(0)

  // This device has no copy, so taking it fails; the tab is free to join again after that.
  arrive()
  await expect(restarting).rejects.toThrow('no copy')
  await startCloudRoom(store).catch(() => undefined)
  expect(ticketRequests).toBe(1)
})
