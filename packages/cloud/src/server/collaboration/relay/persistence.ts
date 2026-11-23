import type { CollaborationChannel } from '#cloud/contract'
import type { CloudDatabase } from '#cloud/server/db'
import type { ObjectStore } from '#cloud/server/objects'
import { sha256 } from '@noble/hashes/sha2.js'
import { fromUint8Array } from 'js-base64'
import type { Kysely, Transaction } from 'kysely'

export type CollaborationRoomIdentity = {
  documentId: string
  roomEpoch: number
  /** The design room, or the threads room (fork, docs/06 §2.0); the design when unset. */
  channel?: CollaborationChannel
}

/**
 * Where a room's rows live: the design room's in upstream's tables, measured against the
 * document's collaboration epoch; the threads room's in its own, against its threads epoch.
 */
function roomTables(room: CollaborationRoomIdentity) {
  return room.channel === 'threads'
    ? ({
        snapshot: 'threadRoomSnapshot',
        update: 'threadRoomUpdate',
        epoch: 'threadsEpoch',
        prefix: `collaboration/${room.documentId}/threads/${room.roomEpoch}`
      } as const)
    : ({
        snapshot: 'documentRoomSnapshot',
        update: 'documentRoomUpdate',
        epoch: 'collaborationEpoch',
        prefix: `collaboration/${room.documentId}/${room.roomEpoch}`
      } as const)
}

/** A room as the store keeps it: its last snapshot and the updates logged after it. */
export type SavedRoom = {
  snapshot: Uint8Array | null
  /** The updates after the snapshot, in the order they were logged. */
  updates: Uint8Array[]
  /** The sequence of the last update the snapshot or the log holds; 0 for a new room. */
  sequence: number
}

/**
 * The relay's saved copy of each room's document, by document and collaboration epoch: a snapshot
 * and an append-only log of the updates after it. Each room has one writer, the relay that holds
 * it, so sequences only grow.
 */
export type CollaborationStateStore = {
  load(room: CollaborationRoomIdentity): Promise<SavedRoom>
  /**
   * Logs one update; fails when the sequence is already taken. Writes nothing once a restore moved
   * the document past the room's epoch, since that room never opens again.
   */
  append(room: CollaborationRoomIdentity, sequence: number, update: Uint8Array): Promise<void>
  /**
   * Replaces the snapshot with `state`, which holds every update through `sequence`, and drops
   * those updates; running it again leaves the same room. Like `append`, it changes no room of an
   * epoch a restore replaced.
   */
  compact(room: CollaborationRoomIdentity, sequence: number, state: Uint8Array): Promise<void>
}

/**
 * Whether the document is still at the room's epoch, holding its row so a restore, which advances
 * the epoch and deletes the replaced rooms' rows, waits for this write or this write sees it.
 */
async function holdsEpoch(
  transaction: Transaction<CloudDatabase>,
  room: CollaborationRoomIdentity
): Promise<boolean> {
  const { epoch } = roomTables(room)
  const document = await transaction
    .selectFrom('document')
    .select(epoch)
    .where('id', '=', room.documentId)
    .forShare()
    .executeTakeFirst()
  return document?.[epoch] === room.roomEpoch
}

/** A snapshot is a Yjs update, as the store hands it back. */
const SNAPSHOT_CONTENT_TYPE = 'application/octet-stream'

/**
 * Where a room's snapshots go. Each compaction writes a new file and points the room at it; the one
 * it replaced is no longer referenced, and the object sweep removes it as it does a deleted
 * revision's file.
 */
function snapshotKey(room: CollaborationRoomIdentity): string {
  return `${roomTables(room).prefix}/${crypto.randomUUID()}.yjs`
}

/**
 * A store keeping each room's snapshot as a file in the object store and the updates logged after
 * it in the database, so the database holds only what changed since the last snapshot.
 */
export function createCollaborationStateStore(
  database: Kysely<CloudDatabase>,
  objects: Pick<ObjectStore, 'write' | 'read'>
): CollaborationStateStore {
  return {
    async load(room) {
      const tables = roomTables(room)
      const snapshot = await database
        .selectFrom(`${tables.snapshot} as snapshot`)
        .innerJoin('storageObject', 'storageObject.id', 'snapshot.snapshotObjectId')
        .select(['storageObject.objectKey', 'snapshot.throughSequence'])
        .where('snapshot.documentId', '=', room.documentId)
        .where('snapshot.roomEpoch', '=', room.roomEpoch)
        .executeTakeFirst()
      const state = snapshot ? await objects.read(snapshot.objectKey) : null
      if (snapshot && !state) {
        throw new Error(`The snapshot of room ${room.documentId}:${room.roomEpoch} is missing`)
      }
      const through = snapshot?.throughSequence ?? 0
      const updates = await database
        .selectFrom(tables.update)
        .select(['sequence', 'data'])
        .where('documentId', '=', room.documentId)
        .where('roomEpoch', '=', room.roomEpoch)
        .where('sequence', '>', through)
        .orderBy('sequence')
        .execute()
      return {
        snapshot: state,
        updates: updates.map((row) => new Uint8Array(row.data)),
        sequence: updates.at(-1)?.sequence ?? through
      }
    },

    async append(room, sequence, update) {
      await database.transaction().execute(async (transaction) => {
        if (!(await holdsEpoch(transaction, room))) return
        await transaction
          .insertInto(roomTables(room).update)
          .values({
            documentId: room.documentId,
            roomEpoch: room.roomEpoch,
            sequence,
            data: update
          })
          .execute()
      })
    },

    async compact(room, sequence, state) {
      // The file is recorded before it is written and referenced only once the room points at it,
      // so a compaction that fails anywhere leaves a file nothing refers to, which the object sweep
      // removes; none is ever deleted while a room might still point at it.
      const snapshotObjectId = crypto.randomUUID()
      const objectKey = snapshotKey(room)
      const checksum = fromUint8Array(sha256(state))
      await database
        .insertInto('storageObject')
        .values({
          id: snapshotObjectId,
          objectKey,
          checksum,
          byteSize: state.byteLength,
          contentType: SNAPSHOT_CONTENT_TYPE
        })
        .execute()
      await objects.write({
        key: objectKey,
        bytes: state,
        contentType: SNAPSHOT_CONTENT_TYPE,
        checksum
      })
      await database.transaction().execute(async (transaction) => {
        if (!(await holdsEpoch(transaction, room))) return
        const tables = roomTables(room)
        await transaction
          .insertInto(tables.snapshot)
          .values({
            documentId: room.documentId,
            roomEpoch: room.roomEpoch,
            snapshotObjectId,
            throughSequence: sequence,
            updatedAt: new Date()
          })
          .onConflict((conflict) =>
            conflict.columns(['documentId', 'roomEpoch']).doUpdateSet({
              snapshotObjectId,
              throughSequence: sequence,
              updatedAt: new Date()
            })
          )
          .execute()
        await transaction
          .deleteFrom(tables.update)
          .where('documentId', '=', room.documentId)
          .where('roomEpoch', '=', room.roomEpoch)
          .where('sequence', '<=', sequence)
          .execute()
      })
    }
  }
}
