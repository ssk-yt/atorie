import type { CollaborationTicket } from '@open-pencil/cloud/contract'

import type { JoinCollabRoom } from '@/app/collab/transport'
import { createCloudRelayJoin } from '@/app/collab/transport/cloud'

/**
 * Whether a refreshed ticket keeps the tab in the room it joined as it joined it. A restore
 * moves the document to a new room, and access that changed, as when the owner fills or frees
 * their storage, needs the room joined again with it; either ends this one.
 */
export function keepsRoom(
  first: Pick<CollaborationTicket, 'roomId' | 'permission' | 'readOnly'>,
  next: Pick<CollaborationTicket, 'roomId' | 'permission' | 'readOnly'>
): boolean {
  return (
    next.roomId === first.roomId &&
    next.permission === first.permission &&
    next.readOnly === first.readOnly
  )
}

/**
 * The relay connection for a room, presenting the ticket just issued first and a fresh one from
 * `next` before each expires.
 */
export function cloudRelayTransport(
  url: string,
  first: CollaborationTicket,
  next: () => Promise<CollaborationTicket>,
  events: { onRestored?: () => void; onRefused?: (refusal: { tooLarge: boolean }) => void } = {}
): JoinCollabRoom {
  let unused: CollaborationTicket | null = first
  return createCloudRelayJoin({
    url,
    async ticket() {
      const ticket = unused ?? (await next())
      unused = null
      if (!keepsRoom(first, ticket)) return null
      return { token: ticket.token, expiresAt: ticket.expiresAt }
    },
    onRestored: events.onRestored,
    onRefused: events.onRefused,
    heartbeat: first.relayHeartbeat
  })
}
