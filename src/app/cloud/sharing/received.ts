import { shallowRef } from 'vue'

import type { CloudAPIClient } from '@open-pencil/cloud/client'
import type { ReceivedInvitation } from '@open-pencil/cloud/contract'

import { findCloudServer } from '../servers/store'
import { cloudAPIClient, cloudConnection } from '../sessions/connection'

/**
 * Fork (docs/07 §9.1): invitations naming the signed-in account, as Home last heard them. The
 * Cloud sends no invitation email, so Home is where they arrive: Shared with you lists them above
 * its files and the sidebar counts them. Only Home's server's are kept.
 */
export const receivedInvitations = shallowRef<{
  serverId: string
  invitations: readonly ReceivedInvitation[]
} | null>(null)

/** The invitations Home last heard from `serverId`; none for another server. */
export function receivedInvitationsOn(serverId: string | null): readonly ReceivedInvitation[] {
  const current = receivedInvitations.value
  return current?.serverId === serverId ? current.invitations : []
}

function apiClient(serverId: string): CloudAPIClient | null {
  const server = findCloudServer(serverId)
  const discovery = cloudConnection(serverId).discovery
  return server && discovery ? cloudAPIClient(server, discovery) : null
}

/** Asks `serverId` again. A server from before this list, or one that fails, keeps what was shown. */
export async function refreshReceivedInvitations(serverId: string): Promise<void> {
  const client = apiClient(serverId)
  if (!client) return
  try {
    receivedInvitations.value = { serverId, invitations: await client.listReceivedInvitations() }
  } catch {
    if (receivedInvitations.value?.serverId !== serverId) receivedInvitations.value = null
  }
}

function drop(serverId: string, invitationId: string) {
  const current = receivedInvitations.value
  if (current?.serverId !== serverId) return
  receivedInvitations.value = {
    serverId,
    invitations: current.invitations.filter((invitation) => invitation.id !== invitationId)
  }
}

/**
 * Accepts or declines an invitation. One withdrawn, expired, or already answered elsewhere fails,
 * and the list is asked again so it goes; the caller says so.
 */
export async function answerReceivedInvitation(
  serverId: string,
  invitationId: string,
  answer: 'accept' | 'decline'
): Promise<void> {
  const client = apiClient(serverId)
  if (!client) throw new Error('Cloud is not connected')
  try {
    if (answer === 'accept') await client.acceptReceivedInvitation(invitationId)
    else await client.declineReceivedInvitation(invitationId)
    drop(serverId, invitationId)
  } catch (error) {
    await refreshReceivedInvitations(serverId)
    throw error
  }
}
