import {
  COLLABORATION_CHANNELS,
  collaborationPrincipalSchema,
  threadsRoomId,
  type CollaborationChannel,
  type CollaborationPrincipal,
  type DocumentPermission
} from '#cloud/contract'
import { designRoomId } from '#cloud/server/documents/rooms'
import { jwtVerify } from 'jose'
import * as v from 'valibot'

const relayClaimsSchema = v.object({
  documentId: v.pipe(v.string(), v.uuid()),
  roomId: v.string(),
  principal: collaborationPrincipalSchema,
  permission: v.picklist(['view', 'edit']),
  roomEpoch: v.pipe(v.number(), v.integer(), v.minValue(0)),
  serverEnforcedWrites: v.literal(true),
  channel: v.optional(v.picklist(COLLABORATION_CHANNELS), 'design'),
  exp: v.pipe(v.number(), v.integer())
})

export type RelayAuthorization = {
  roomId: string
  documentId: string
  roomEpoch: number
  /** The document's design room, or its threads room (fork, docs/06 §2.0). */
  channel: CollaborationChannel
  permission: DocumentPermission
  principal: CollaborationPrincipal
  /** When the ticket stops being valid, in milliseconds since the epoch. */
  expiresAt: number
}

/** Verifies a collaboration ticket issued for the relay; throws for anything else. */
export async function authorizeRelayTicket(
  token: string,
  authSecret: string
): Promise<RelayAuthorization> {
  const verified = await jwtVerify(token, new TextEncoder().encode(authSecret), {
    algorithms: ['HS256']
  })
  const claims = v.parse(relayClaimsSchema, verified.payload)
  const expected =
    claims.channel === 'design'
      ? designRoomId(claims.documentId, claims.roomEpoch)
      : threadsRoomId(claims.documentId, claims.roomEpoch)
  if (claims.roomId !== expected) {
    throw new Error('Collaboration ticket names a different room')
  }
  return {
    roomId: claims.roomId,
    documentId: claims.documentId,
    roomEpoch: claims.roomEpoch,
    channel: claims.channel,
    permission: claims.permission,
    principal: claims.principal,
    expiresAt: claims.exp * 1000
  }
}

export function principalKey(principal: CollaborationPrincipal): string {
  return principal.kind === 'user' ? `user:${principal.userId}` : `guest:${principal.guestId}`
}
