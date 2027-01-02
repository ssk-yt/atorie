import {
  RELAY_DOCUMENT_PARAM,
  threadsRoomId,
  type CollaborationChannel,
  type CollaborationPrincipal,
  type CollaborationTicket,
  type DocumentPermission,
  type ResolveDocumentShareInput,
  type RoomFormat
} from '#cloud/contract'
import type { CloudActor } from '#cloud/server/auth'
import type { CloudDatabase } from '#cloud/server/db'
import { DocumentNotFoundError } from '#cloud/server/documents'
import { resolveDocumentAccess } from '#cloud/server/documents/access'
import { designRoomId, endReplacedRooms, startRoomOver } from '#cloud/server/documents/rooms'
import { CLOUD_FEATURE_KEYS } from '#cloud/server/policy/keys'
import type { CloudPolicy } from '#cloud/server/policy/policy'
import { storageLimitReached } from '#cloud/server/policy/storage'
import { workspacePolicyContext } from '#cloud/server/policy/workspace'
import type { DocumentSharingService } from '#cloud/server/sharing'
import { base64url, SignJWT } from 'jose'
import type { Kysely } from 'kysely'
import { withQuery } from 'ufo'

const TICKET_LIFETIME_SECONDS = 5 * 60

/**
 * The key a room's peers encrypt with. A threads room mixes its channel in, so the design room's
 * key, which every viewer holds, never opens the threads.
 */
async function derivedRoomKey(
  authSecret: string,
  documentId: string,
  roomEpoch: number,
  channel: CollaborationChannel = 'design'
) {
  const room = channel === 'design' ? 'room' : `${channel}-room`
  const inputBytes = new TextEncoder().encode(`${authSecret}:${room}:${documentId}:${roomEpoch}`)
  const key = await crypto.subtle.importKey('raw', inputBytes, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(`openpencil-cloud:${documentId}`),
      info: new TextEncoder().encode(
        channel === 'design' ? `collaboration-room:${roomEpoch}` : `${channel}-room:${roomEpoch}`
      )
    },
    key,
    256
  )
  return base64url.encode(new Uint8Array(bits))
}

export type CollaborationTicketClaims = {
  authSecret: string
  documentId: string
  principal: CollaborationPrincipal
  permission: DocumentPermission
  /** Why a peer who could edit only views, which the editor explains; never part of the token. */
  readOnly?: 'storage-limit'
  roomEpoch: number
  /** The design room, or the threads room (docs/06 §2.0); the design when unset. */
  channel?: CollaborationChannel
  /** What the design room holds, for the app to follow it as; never part of the token. */
  roomFormat?: RoomFormat
  /**
   * The relay that enforces writes; without one the ticket is for peer-to-peer rooms. The ticket's
   * URL names the document, so a runtime can route the socket to where the room lives.
   */
  relayURL?: string
}

/** Signs a ticket for a document's collaboration room once access has been decided. */
export async function signCollaborationTicket({
  authSecret,
  documentId,
  principal,
  permission,
  readOnly,
  roomEpoch,
  channel = 'design',
  roomFormat = 'layers',
  relayURL
}: CollaborationTicketClaims): Promise<CollaborationTicket> {
  const issuedAt = Math.floor(Date.now() / 1000)
  const expiresAtSeconds = issuedAt + TICKET_LIFETIME_SECONDS
  const roomId =
    channel === 'design'
      ? designRoomId(documentId, roomEpoch)
      : threadsRoomId(documentId, roomEpoch)
  const roomKey = await derivedRoomKey(authSecret, documentId, roomEpoch, channel)
  // A design ticket stays as upstream signs it; only a threads ticket names its channel.
  const claims = {
    documentId,
    roomId,
    principal,
    permission,
    roomEpoch,
    serverEnforcedWrites: Boolean(relayURL),
    ...(channel === 'threads' && { channel })
  }
  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAtSeconds)
    .setSubject(principal.kind === 'user' ? principal.userId : principal.guestId)
    .sign(new TextEncoder().encode(authSecret))
  const ticket = {
    token,
    provider: 'trystero' as const,
    ...(readOnly && { readOnly }),
    ...(roomFormat !== 'layers' && { roomFormat }),
    ...claims,
    roomKey,
    expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
    relayHeartbeat: false
  }
  if (!relayURL) return ticket
  // This deployment's relay answers the heartbeat, which editors then use to notice a lost socket.
  return {
    ...ticket,
    provider: 'relay' as const,
    serverURL: withQuery(relayURL, { [RELAY_DOCUMENT_PARAM]: documentId }),
    relayHeartbeat: true
  }
}

export type CollaborationTicketServiceOptions = {
  database: Kysely<CloudDatabase>
  sharing: DocumentSharingService
  authSecret: string
  relayURL?: string
  policy?: CloudPolicy
  deploymentMode?: 'official' | 'self-hosted'
  /** Ends the rooms a document left, as the relay does after a restore. */
  onRoomReplaced?: (documentId: string) => void
}

export function createCollaborationTicketService({
  database,
  sharing,
  authSecret,
  relayURL,
  policy,
  deploymentMode = 'self-hosted',
  onRoomReplaced
}: CollaborationTicketServiceOptions) {
  /**
   * The permission a ticket carries: an owner at their storage limit leaves their documents
   * read-only, so whoever could edit them views them instead, and the ticket says why.
   */
  async function ticketPermission(documentId: string, permission: DocumentPermission) {
    if (
      permission === 'edit' &&
      (await storageLimitReached(database, policy, { documentId }, deploymentMode))
    ) {
      return { permission: 'view' as const, readOnly: 'storage-limit' as const }
    }
    return { permission }
  }

  return {
    /**
     * A ticket for the document's live room. `followsChanges` says the app can follow a room of
     * changes (fork, docs/07 §9.1); one that cannot is told there is no room, as it would take the
     * few layers such a room holds for the whole document.
     */
    async issueUserTicket(
      actor: CloudActor,
      documentId: string,
      followsChanges = false
    ): Promise<CollaborationTicket> {
      const access = await resolveDocumentAccess(database, actor.userId, documentId)
      if (!access) throw new DocumentNotFoundError()
      if (policy) {
        const context = await workspacePolicyContext(
          database,
          { documentId },
          { actorId: actor.userId, deploymentMode }
        )
        if (!context || !(await policy.boolean(CLOUD_FEATURE_KEYS.collaboration, false, context))) {
          throw new DocumentNotFoundError()
        }
      }
      const document = await database
        .selectFrom('document')
        .select(['collaborationEpoch', 'roomFormat'])
        .where('id', '=', documentId)
        .where('deletedAt', 'is', null)
        .where('disabledAt', 'is', null)
        .executeTakeFirst()
      if (!document || (document.roomFormat === 'changes' && !followsChanges)) {
        throw new DocumentNotFoundError()
      }
      return signCollaborationTicket({
        authSecret,
        documentId,
        principal: { kind: 'user', userId: actor.userId, name: actor.name, email: actor.email },
        ...(await ticketPermission(documentId, access.permission)),
        roomEpoch: document.collaborationEpoch,
        roomFormat: document.roomFormat,
        relayURL
      })
    },

    /**
     * Has the document's live room hold only what changed since its stored file, for an editor
     * whose document is too large for a room of all its layers. The room starts over, once however
     * many ask; one who asks from a room the document has left changes nothing.
     */
    async startChangesRoom(actor: CloudActor, documentId: string, roomId: string): Promise<void> {
      const replaced = await database.transaction().execute(async (transaction) => {
        const access = await resolveDocumentAccess(transaction, actor.userId, documentId)
        if (access?.permission !== 'edit') throw new DocumentNotFoundError()
        const document = await transaction
          .selectFrom('document')
          .select(['collaborationEpoch', 'roomFormat'])
          .where('id', '=', documentId)
          .forUpdate()
          .executeTakeFirstOrThrow()
        const current = designRoomId(documentId, document.collaborationEpoch) === roomId
        if (!current || document.roomFormat === 'changes') return false
        await transaction
          .updateTable('document')
          .set({ roomFormat: 'changes' })
          .where('id', '=', documentId)
          .execute()
        await startRoomOver(transaction, documentId)
        return true
      })
      if (replaced) endReplacedRooms(onRoomReplaced, documentId)
    },

    /**
     * A ticket for the document's threads room (docs/06 §2.0): for people who may edit it, and for
     * its viewers too when its threads are shown to viewers. Anyone else is told there is none, so
     * the editor shows no threads.
     */
    async issueThreadsTicket(actor: CloudActor, documentId: string): Promise<CollaborationTicket> {
      const access = await resolveDocumentAccess(database, actor.userId, documentId)
      if (!access) throw new DocumentNotFoundError()
      if (policy) {
        const context = await workspacePolicyContext(
          database,
          { documentId },
          { actorId: actor.userId, deploymentMode }
        )
        if (!context || !(await policy.boolean(CLOUD_FEATURE_KEYS.collaboration, false, context))) {
          throw new DocumentNotFoundError()
        }
      }
      const document = await database
        .selectFrom('document')
        .select(['threadsEpoch', 'threadVisibility'])
        .where('id', '=', documentId)
        .where('deletedAt', 'is', null)
        .where('disabledAt', 'is', null)
        .executeTakeFirst()
      if (!document) throw new DocumentNotFoundError()
      if (document.threadVisibility === 'editors' && access.permission !== 'edit') {
        throw new DocumentNotFoundError()
      }
      return signCollaborationTicket({
        authSecret,
        documentId,
        principal: { kind: 'user', userId: actor.userId, name: actor.name, email: actor.email },
        ...(await ticketPermission(documentId, access.permission)),
        roomEpoch: document.threadsEpoch,
        channel: 'threads',
        relayURL
      })
    },

    /**
     * A ticket for someone who opened the document's link; with `channel: 'threads'`, for its
     * threads room (fork, docs/06 §2.0), which a viewer gets only once the threads are shown to
     * viewers.
     */
    async issueShareTicket(
      shareId: string,
      input: ResolveDocumentShareInput,
      actor?: CloudActor,
      channel: 'design' | 'threads' = 'design'
    ): Promise<CollaborationTicket> {
      const resolved = await sharing.resolveShare(shareId, input, actor)
      if (policy) {
        const context = await workspacePolicyContext(
          database,
          { documentId: resolved.documentId },
          { actorId: actor?.userId, deploymentMode }
        )
        if (!context || !(await policy.boolean(CLOUD_FEATURE_KEYS.collaboration, false, context))) {
          throw new DocumentNotFoundError()
        }
        if (!actor && !(await policy.boolean(CLOUD_FEATURE_KEYS.guestPresence, false, context))) {
          throw new DocumentNotFoundError()
        }
      }
      const document = await database
        .selectFrom('document')
        .select(['collaborationEpoch', 'threadsEpoch', 'threadVisibility', 'roomFormat'])
        .where('id', '=', resolved.documentId)
        .where('deletedAt', 'is', null)
        .where('disabledAt', 'is', null)
        .executeTakeFirst()
      if (!document) throw new DocumentNotFoundError()
      const threads = channel === 'threads'
      // A link's tab shows the stored file instead, which it cannot take again as a room of
      // changes may ask it to.
      if (!threads && document.roomFormat === 'changes') throw new DocumentNotFoundError()
      if (threads && document.threadVisibility === 'editors' && resolved.permission !== 'edit') {
        throw new DocumentNotFoundError()
      }
      return signCollaborationTicket({
        authSecret,
        documentId: resolved.documentId,
        principal: resolved.principal,
        ...(await ticketPermission(resolved.documentId, resolved.permission)),
        roomEpoch: threads ? document.threadsEpoch : document.collaborationEpoch,
        ...(threads ? { channel: 'threads' as const } : {}),
        relayURL
      })
    }
  }
}

export type CollaborationTicketService = ReturnType<typeof createCollaborationTicketService>
