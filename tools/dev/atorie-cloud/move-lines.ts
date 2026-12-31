/**
 * Moves the finished lines of a Cloud document's threads out of its room into blobs (fork,
 * docs/06 §2.2), so a room near its limit takes messages again. Each thread keeps its last run, and
 * any run that has not ended, in the room. What it writes goes on from the room's own history, so a
 * copy that still holds the old lines joins without bringing them back.
 *
 *   tools/dev/atorie-cloud/move-lines.sh --document <id> --backup <directory> [--write]
 *
 * Without --write it only measures and checks. Everyone has to have the document closed while it
 * writes, or a relay holding the room could save its own copy over the lighter one.
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { fromUint8Array } from 'js-base64'
import * as v from 'valibot'
import * as Y from 'yjs'

import {
  createPostgresCloudDatabase,
  createS3ObjectStore,
  loadNodeCloudServerConfig
} from '@open-pencil/cloud/runtime/node'
import { createCollaborationStateStore } from '@open-pencil/cloud/server'
import { transcriptLineSchema, type TranscriptLine } from '@open-pencil/threads/protocol'

import { packLines, readMovedLines } from '@/app/threads/live/moved'
import { threadsRoom, type ThreadsRoom } from '@/app/threads/live/room'

/** How many lines one blob holds: a few hundred kilobytes, read whole as a thread opens. */
const LINES_PER_BLOB = 1000
const CONTENT_TYPE = 'application/octet-stream'

const { values } = parseArgs({
  options: {
    document: { type: 'string' },
    backup: { type: 'string' },
    write: { type: 'boolean', default: false }
  }
})
const documentId = values.document
const backup = values.backup
if (!documentId || !backup) throw new Error('--document and --backup are required')

const config = await loadNodeCloudServerConfig(process.env)
const database = createPostgresCloudDatabase({
  connectionString: config.databaseURL,
  statementTimeoutMs: null
})
const objects = createS3ObjectStore(config)
const store = createCollaborationStateStore(database, objects)
const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`

const document = await database
  .selectFrom('document')
  .select(['name', 'workspaceId', 'threadsEpoch', 'createdBy'])
  .where('id', '=', documentId)
  .executeTakeFirstOrThrow()
const room = { documentId, roomEpoch: document.threadsEpoch, channel: 'threads' as const }
const saved = await store.load(room)
// Kept whole, deletions too, as the backup.
const before = Y.mergeUpdates([...(saved.snapshot ? [saved.snapshot] : []), ...saved.updates])

const blobs = new Map<string, Uint8Array<ArrayBuffer>>()
/** A blob the workspace holds under this SHA-256, or null. */
async function storedBlob(hash: string): Promise<Uint8Array | null> {
  const row = await database
    .selectFrom('workspaceImage')
    .innerJoin('storageObject', 'storageObject.id', 'workspaceImage.storageObjectId')
    .select('storageObject.objectKey')
    .where('workspaceImage.workspaceId', '=', document.workspaceId)
    .where('workspaceImage.checksum', '=', fromUint8Array(hexToBytes(hash)))
    .executeTakeFirst()
  return row ? objects.read(row.objectKey) : null
}
/** Blobs earlier moves left, read once. */
const earlier = new Map<string, Promise<Uint8Array | null>>()
async function readBlob(hash: string) {
  let bytes: Uint8Array | null | undefined = blobs.get(hash)
  if (!bytes) {
    const reading = earlier.get(hash) ?? storedBlob(hash)
    earlier.set(hash, reading)
    bytes = await reading
  }
  return bytes ? { bytes } : null
}
function opened(...updates: Uint8Array[]): ThreadsRoom {
  const doc = new Y.Doc()
  for (const update of updates) Y.applyUpdate(doc, update)
  return threadsRoom(documentId ?? '', doc, Promise.resolve(), readBlob)
}
/** Every record and every line of a room, as its readers see them. */
async function contents(of: ThreadsRoom): Promise<string> {
  await of.linesReady()
  const threads = of.threads().toSorted((a, b) => a.id.localeCompare(b.id))
  return JSON.stringify({
    threads: threads.map((thread) => [thread, of.lines(thread.id), of.runs(thread.id)]),
    agents: of.agents(),
    config: of.config(),
    prompts: of.agentPrompts(),
    removed: of.removedLines().toSorted(),
    restores: of.restores(),
    places: [...of.places()].toSorted(([a], [b]) => a.localeCompare(b))
  })
}

const source = opened(before)
const working = opened(before)
let moved = 0
let kept = 0
working.doc.transact(() => {
  for (const id of working.doc.getMap('threads').keys()) {
    const array = working.doc.getArray<unknown>(`threadLines:${id}`)
    const items = array.toArray()
    // What earlier moves left comes first; the lines after it are what the room gained since.
    const start = items.filter((item) => readMovedLines(item)).length
    const raw = items.slice(start)
    if (!raw.every((item): item is TranscriptLine => v.is(transcriptLineSchema, item))) {
      console.log(`${id}: left alone, its lines are not in the order expected`)
      kept += raw.length
      continue
    }
    const open = new Set(working.runs(id).flatMap((run) => (run.endedAt ? [] : [run.id])))
    const last = raw.at(-1)?.runId
    const end = raw.findIndex((line) => line.runId === last || open.has(line.runId))
    // The elements as they stand, not as the schema reads them, so nothing it leaves out is lost.
    const finished = end === -1 ? [] : raw.slice(0, end)
    kept += raw.length - finished.length
    if (finished.length === 0) continue
    const elements: { moved: string; count: number }[] = []
    for (let from = 0; from < finished.length; from += LINES_PER_BLOB) {
      const part = finished.slice(from, from + LINES_PER_BLOB)
      const bytes = packLines(part)
      const hash = bytesToHex(sha256(bytes))
      blobs.set(hash, bytes)
      elements.push({ moved: hash, count: part.length })
    }
    array.delete(start, finished.length)
    array.insert(start, elements)
    moved += finished.length
  }
})
const after = Y.encodeStateAsUpdate(working.doc)

const expected = await contents(source)
const same = {
  'the lighter room': (await contents(opened(after))) === expected,
  'an old copy taking it': (await contents(opened(before, after))) === expected,
  'it taking an old copy': (await contents(opened(after, before))) === expected
}
const rejoined = Y.encodeStateAsUpdate(opened(after, before).doc)
const blobBytes = [...blobs.values()].reduce((sum, bytes) => sum + bytes.byteLength, 0)
console.log(
  `${document.name} (${documentId}), threads epoch ${room.roomEpoch}, sequence ${saved.sequence}`
)
console.log(
  `room ${mib(before.byteLength)} -> ${mib(after.byteLength)}, ${mib(rejoined.byteLength)} once an old copy joined`
)
console.log(`${moved} lines moved into ${blobs.size} blobs (${mib(blobBytes)}), ${kept} kept`)
console.log('reads the same:', JSON.stringify(same))
if (Object.values(same).includes(false)) throw new Error('The lighter room does not read the same')

await mkdir(backup, { recursive: true })
await Bun.write(
  join(backup, `${documentId}-threads-${room.roomEpoch}-${saved.sequence}.yjs`),
  before
)
for (const [hash, bytes] of blobs) await Bun.write(join(backup, 'blobs', hash), bytes)
console.log('backed up in', backup)

if (values.write && blobs.size > 0) {
  // The blobs first, so the room never names one that is not there.
  for (const [hash, bytes] of blobs) {
    const checksum = fromUint8Array(sha256(bytes))
    const held = await database
      .selectFrom('workspaceImage')
      .select('checksum')
      .where('workspaceId', '=', document.workspaceId)
      .where('checksum', '=', checksum)
      .executeTakeFirst()
    const id = crypto.randomUUID()
    const objectKey = `documents/${document.workspaceId}/images/${id}`
    if (!held) await objects.write({ key: objectKey, bytes, contentType: CONTENT_TYPE, checksum })
    await database.transaction().execute(async (transaction) => {
      if (!held) {
        await transaction
          .insertInto('storageObject')
          .values({
            id,
            objectKey,
            checksum,
            byteSize: bytes.byteLength,
            contentType: CONTENT_TYPE
          })
          .execute()
        await transaction
          .insertInto('workspaceImage')
          .values({ workspaceId: document.workspaceId, checksum, storageObjectId: id })
          .execute()
        await transaction
          .updateTable('workspaceStorageUsage')
          .set({
            committedBytes: (expression) => expression('committedBytes', '+', bytes.byteLength),
            updatedAt: new Date()
          })
          .where('workspaceId', '=', document.workspaceId)
          .execute()
      }
      await transaction
        .insertInto('threadAttachment')
        .values({
          documentId,
          workspaceId: document.workspaceId,
          checksum,
          kind: 'file',
          mediaType: CONTENT_TYPE,
          name: null,
          createdBy: document.createdBy
        })
        .onConflict((conflict) => conflict.columns(['documentId', 'checksum']).doNothing())
        .execute()
    })
    const read = await storedBlob(hash)
    if (!read || bytesToHex(sha256(read)) !== hash) throw new Error(`Blob ${hash} did not store`)
  }
  const now = await store.load(room)
  if (now.sequence !== saved.sequence) throw new Error('The room changed meanwhile: run it again')
  await store.compact(room, saved.sequence, after)
  const written = await store.load(room)
  const reads = written.snapshot && (await contents(opened(written.snapshot, ...written.updates)))
  console.log('written; the stored room reads the same:', reads === expected)
}
await database.destroy()
// The app's modules keep timers that would hold the process open.
process.exit(0)
