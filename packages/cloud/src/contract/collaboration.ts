import * as v from 'valibot'

import { documentPermissionSchema } from './documents'

export const collaborationPrincipalSchema = v.variant('kind', [
  v.object({
    kind: v.literal('user'),
    userId: v.string(),
    name: v.string(),
    email: v.pipe(v.string(), v.email())
  }),
  v.object({
    kind: v.literal('guest'),
    guestId: v.string(),
    name: v.string()
  })
])
export type CollaborationPrincipal = v.InferOutput<typeof collaborationPrincipalSchema>

/**
 * Who the relay verified a peer to be, as it writes into that peer's presence under `cloud`, so
 * other peers can trust it over what the peer says of itself.
 */
export const cloudPresenceSchema = v.object({
  kind: v.picklist(['user', 'guest']),
  id: v.string(),
  name: v.string(),
  permission: documentPermissionSchema
})
export type CloudPresence = v.InferOutput<typeof cloudPresenceSchema>

/**
 * Which of a document's rooms a ticket opens: its design, or its threads (fork, docs/06 §2.0),
 * whose room a version restore leaves as it is. A ticket without one opens the design.
 */
export const COLLABORATION_CHANNELS = ['design', 'threads'] as const
export type CollaborationChannel = (typeof COLLABORATION_CHANNELS)[number]

/** A threads room's ID: the design room's, `cloud:<document>:<epoch>`, with the channel in it. */
export function threadsRoomId(documentId: string, roomEpoch: number): string {
  return `cloud:${documentId}:threads:${roomEpoch}`
}

/**
 * What a document's live room holds (fork, docs/07 §9.1): every layer, or only what changed since
 * its stored file, as the room of a document too large for the first does.
 */
export const ROOM_FORMATS = ['layers', 'changes'] as const
export type RoomFormat = (typeof ROOM_FORMATS)[number]

/** What an app that can follow a room of changes says in asking for a ticket; others get none. */
export const collaborationTicketQuerySchema = v.object({
  formats: v.optional(v.literal('changes'))
})
export type CollaborationTicketQuery = v.InferOutput<typeof collaborationTicketQuerySchema>

/** Moves a document to a room of changes, from the room the app was in. */
export const changesRoomSchema = v.object({
  roomId: v.pipe(v.string(), v.minLength(1), v.maxLength(200))
})
export type ChangesRoomInput = v.InferOutput<typeof changesRoomSchema>

export const collaborationTicketSchema = v.object({
  token: v.string(),
  /** Left out for a room that holds every layer. */
  roomFormat: v.optional(v.picklist(ROOM_FORMATS)),
  channel: v.optional(v.picklist(COLLABORATION_CHANNELS)),
  provider: v.optional(v.picklist(['trystero', 'relay'])),
  serverURL: v.optional(v.pipe(v.string(), v.url())),
  documentId: v.pipe(v.string(), v.uuid()),
  roomId: v.string(),
  roomKey: v.pipe(v.string(), v.minLength(43), v.maxLength(128)),
  principal: collaborationPrincipalSchema,
  permission: documentPermissionSchema,
  /**
   * Why a peer whose access would let them edit may only view: `storage-limit` when the document's
   * owner holds their whole storage allowance, until they free space or their plan grows.
   */
  readOnly: v.optional(v.picklist(['storage-limit'])),
  roomEpoch: v.pipe(v.number(), v.integer(), v.minValue(0)),
  expiresAt: v.string(),
  serverEnforcedWrites: v.boolean(),
  /**
   * Whether the relay answers `RELAY_HEARTBEAT`. A relay from before it takes a ping for a
   * malformed frame and turns the peer away, so editors ask only a relay that says it answers.
   */
  relayHeartbeat: v.optional(v.boolean(), false)
})
export type CollaborationTicket = v.InferOutput<typeof collaborationTicketSchema>
