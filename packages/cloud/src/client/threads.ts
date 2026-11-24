import {
  inboxResponseSchema,
  threadAccessResponseSchema,
  type ResolveDocumentShareInput,
  type CollaborationTicket,
  type ThreadAccess,
  type ThreadNoticePost,
  type ThreadVisibility
} from '#cloud/contract'
import type { CloudAPI, PublicCloudAPI } from '#cloud/server/api'
import type { hc } from 'hono/client'
import * as v from 'valibot'

import { parseResponse, type CloudClientDiagnostic } from './response'
import { collaborationTicketResponseSchema } from './schema'

const deliveredSchema = v.object({ delivered: v.number() })
const keptSchema = v.object({ kept: v.number() })
const okSchema = v.object({ ok: v.literal(true) })

/**
 * A document's agent threads beside their room (fork, docs/03 §5.3, §5.4): who may read them,
 * people's inboxes, the images and files they hold, and a link guest's ticket to their room.
 */
export function createThreadRequests(
  client: ReturnType<typeof hc<CloudAPI>>,
  publicClient: ReturnType<typeof hc<PublicCloudAPI>>,
  onDiagnostic?: CloudClientDiagnostic
) {
  return {
    async getThreadAccess(documentId: string): Promise<ThreadAccess> {
      const response = await parseResponse(
        client.documents[':documentId']['thread-access'].$get({ param: { documentId } }),
        threadAccessResponseSchema,
        onDiagnostic
      )
      return response.threads
    },
    async setThreadVisibility(documentId: string, visibility: ThreadVisibility) {
      const response = await parseResponse(
        client.documents[':documentId']['thread-access'].$patch({
          param: { documentId },
          json: { visibility }
        }),
        threadAccessResponseSchema,
        onDiagnostic
      )
      return response.threads
    },
    /** Leaves inbox notices about the document's threads; a 429 past the daily budget. */
    async postThreadNotices(documentId: string, items: ThreadNoticePost[]) {
      return parseResponse(
        client.documents[':documentId'].inbox.$post({ param: { documentId }, json: { items } }),
        deliveredSchema,
        onDiagnostic
      )
    },
    /** Keeps images and files the document's threads hold, already uploaded as its images. */
    async keepThreadAttachments(
      documentId: string,
      attachments: {
        checksum: string
        kind: 'image' | 'file' | 'tool-result' | 'run-changes'
        mediaType: string
        name?: string
      }[]
    ) {
      return parseResponse(
        client.documents[':documentId']['thread-attachments'].$post({
          param: { documentId },
          json: { attachments }
        }),
        keptSchema,
        onDiagnostic
      )
    },
    async getInbox(since?: string) {
      return parseResponse(
        client.inbox.$get({ query: since ? { since } : {} }),
        inboxResponseSchema,
        onDiagnostic
      )
    },
    async readInbox(input: { notices?: string[]; commentThreads?: string[] } | { all: true }) {
      return parseResponse(client.inbox.read.$post({ json: input }), okSchema, onDiagnostic)
    },
    /** A ticket to the threads room of a document opened from its link, for its guests too. */
    async getSharedThreadsTicket(
      shareId: string,
      input: ResolveDocumentShareInput
    ): Promise<CollaborationTicket> {
      const response = await parseResponse(
        publicClient.shares[':shareId']['threads-ticket'].$post({
          param: { shareId },
          json: input
        }),
        collaborationTicketResponseSchema,
        onDiagnostic
      )
      return response.ticket
    }
  }
}
