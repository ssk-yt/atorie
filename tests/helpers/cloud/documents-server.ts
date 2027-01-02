import { spyOn } from 'bun:test'

import { fromUint8Array } from 'js-base64'
import * as v from 'valibot'

import type { DocumentPermission, RoomFormat } from '@open-pencil/cloud/contract'
import { fetchStub } from '@open-pencil/test-support/fetch'

import { addCloudServer } from '@/app/cloud/servers/store'
import { refreshCloudConnection } from '@/app/cloud/sessions/connection'
import { CLOUD_STORAGE_PROVIDER_ID } from '@/app/cloud/sessions/token'
import { createTab, reloadStorageDocumentInTab } from '@/app/tabs'

import { cloudDiscoveryFixture } from '#tests/helpers/cloud/discovery'
import type { Relay } from '#tests/helpers/collab/cloud'

const ORIGIN = 'https://documents.example.com'
const OBJECTS = 'https://objects.example.com'
const WORKSPACE = '0b5a4e0a-2d1c-4d6e-9f1a-6b2c3d4e5f60'
const EXPIRES = '2099-01-01T00:00:00.000Z'

/** What the requests say that this server reads. */
const bodySchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({
    roomId: v.optional(v.string()),
    leftRoom: v.optional(v.string()),
    baseRevisionId: v.nullish(v.string())
  })
)
type Body = v.InferOutput<typeof bodySchema>

const json = (body: unknown, status = 200) => Response.json(body, { status })
const refusal = (code: string, status: number) => json({ error: { code } }, status)

async function checksumOf(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))
  return fromUint8Array(new Uint8Array(digest))
}

/**
 * One document of a Cloud server, with its revisions and its live room on `relay`, answering the
 * app's requests in place of `fetch`. Saving, and giving the room up for one of changes, work as
 * the server does them: a save names the revision it builds on, and one that names the room its
 * tab left starts that room over.
 */
export async function serveCloudDocument(
  relay: Relay,
  first: Uint8Array,
  options: { roomFormat?: RoomFormat; permission?: DocumentPermission; changesRooms?: boolean } = {}
) {
  const documentId = crypto.randomUUID()
  const revisions: { id: string; bytes: Uint8Array; checksum: string }[] = []
  const uploads = new Map<string, { base: string | null; bytes: Uint8Array }>()
  const room = { epoch: 0, format: options.roomFormat ?? 'layers' }
  const drawings: ReturnType<typeof setInterval>[] = []
  const access = { permission: options.permission ?? 'edit', downloads: true }

  const latest = () => {
    const revision = revisions.at(-1)
    if (!revision) throw new Error('The document has no revision')
    return revision
  }
  async function keep(bytes: Uint8Array) {
    revisions.push({ id: crypto.randomUUID(), bytes, checksum: await checksumOf(bytes) })
  }
  await keep(first)

  const roomId = () => `cloud:${documentId}:${room.epoch}`
  function startRoomOver() {
    room.epoch++
    relay.startOver(documentId)
  }
  const summary = () => ({
    id: documentId,
    workspaceId: WORKSPACE,
    name: 'Design',
    currentRevisionId: latest().id,
    version: revisions.length,
    createdAt: '2026-10-10T00:00:00.000Z',
    updatedAt: '2026-10-10T00:00:00.000Z'
  })
  const transfer = (key: string, method: string) => ({
    url: `${OBJECTS}/${key}`,
    method,
    headers: {},
    expiresAt: EXPIRES
  })

  async function ticket(query: URLSearchParams): Promise<Response> {
    if (room.format === 'changes' && query.get('formats') !== 'changes') {
      return refusal('not_found', 404)
    }
    return json({
      ticket: await relay.ticket({
        documentId,
        principal: { kind: 'user', userId: 'user-1', name: 'Ben', email: 'ben@example.com' },
        permission: access.permission,
        roomEpoch: room.epoch,
        roomFormat: room.format
      })
    })
  }

  function startChangesRoom(body: Body): Response {
    if (options.changesRooms === false) return refusal('not_found', 404)
    if (body.roomId === roomId() && room.format !== 'changes') {
      room.format = 'changes'
      startRoomOver()
    }
    return new Response(null, { status: 204 })
  }

  async function commit(uploadId: string, body: Body): Promise<Response> {
    const upload = uploads.get(uploadId)
    if (!upload) return refusal('not_found', 404)
    if (upload.base !== latest().id) return refusal('revision_conflict', 409)
    await keep(upload.bytes)
    if (body.leftRoom === roomId()) startRoomOver()
    return json({ document: summary() })
  }

  function createUpload(body: Body): Response {
    const base = body.baseRevisionId ?? null
    if (base !== latest().id) return refusal('revision_conflict', 409)
    const id = crypto.randomUUID()
    uploads.set(id, { base, bytes: new Uint8Array() })
    return json({ id, upload: { kind: 'single', ...transfer(id, 'PUT') } }, 201)
  }

  function download(): Response {
    const { id, bytes, checksum } = latest()
    return json({
      document: {
        document: summary(),
        revisionId: id,
        byteSize: bytes.byteLength,
        checksum,
        contentType: 'application/octet-stream',
        download: transfer(id, 'GET'),
        images: []
      }
    })
  }

  async function objects(request: Request, key: string): Promise<Response> {
    if (request.method === 'PUT') {
      const upload = uploads.get(key)
      if (upload) upload.bytes = new Uint8Array(await request.arrayBuffer())
      return new Response(null, { status: 200 })
    }
    if (!access.downloads) return new Response(null, { status: 503 })
    const bytes = revisions.find((revision) => revision.id === key)?.bytes
    return bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 })
  }

  async function post(path: string, url: URL, request: Request): Promise<Response> {
    if (path === `/documents/${documentId}/collaboration-ticket`) return ticket(url.searchParams)
    const body = v.parse(bodySchema, await request.text())
    if (path === `/documents/${documentId}/changes-room`) return startChangesRoom(body)
    if (path === `/documents/${documentId}/uploads`) return createUpload(body)
    const committed = /^\/uploads\/([^/]+)\/commit$/.exec(path)
    return committed ? commit(committed[1] ?? '', body) : refusal('not_found', 404)
  }

  let requests = 0
  let stopped = false
  const fetching = spyOn(globalThis, 'fetch').mockImplementation(
    fetchStub(async (input, init) => {
      requests++
      if (stopped) return refusal('not_found', 404)
      const request = new Request(input, init)
      const url = new URL(request.url)
      if (url.origin === OBJECTS) return objects(request, url.pathname.slice(1))
      if (url.pathname === '/.well-known/openpencil') return json(cloudDiscoveryFixture(ORIGIN))
      const path = url.pathname.replace(/^\/api/, '')
      if (request.method === 'POST') return post(path, url, request)
      if (path === '/account/status') {
        const user = { userId: 'user-1', email: 'ben@example.com', name: 'Ben' }
        return json({ user, state: 'active' })
      }
      if (path === '/workspaces') return json({ workspaces: [] })
      return path === `/documents/${documentId}` ? download() : refusal('not_found', 404)
    })
  )
  const server = await addCloudServer({ kind: 'self-hosted', url: ORIGIN })
  await refreshCloudConnection(server)

  return {
    documentId,
    room,
    access,
    roomId,
    /** Every revision the server holds, oldest first. */
    revisions,
    latest,
    /** Stores a revision past the live room, as an app that is in none does. */
    saveElsewhere: keep,
    /** Opens the document in a tab of its own, in no room yet. */
    async open() {
      const { store } = createTab()
      // No canvas draws here, so each page counts as drawn as soon as it is ready.
      const drawing = setInterval(
        () => store.preparationController.acknowledgePresentation(store.state),
        1
      )
      drawings.push(drawing)
      const binding = {
        providerId: CLOUD_STORAGE_PROVIDER_ID,
        profileId: server.id,
        containerId: WORKSPACE,
        documentId
      }
      store.setStorageDocumentSource(binding, 'Design')
      await reloadStorageDocumentInTab(store)
      return store
    },
    /** Lets the requests under way end before the real `fetch` is back, which would look for a server. */
    async stop() {
      stopped = true
      let asked = -1
      while (asked !== requests) {
        asked = requests
        await new Promise((resolve) => {
          setTimeout(resolve, 20)
        })
      }
      fetching.mockRestore()
      for (const drawing of drawings) clearInterval(drawing)
    }
  }
}
