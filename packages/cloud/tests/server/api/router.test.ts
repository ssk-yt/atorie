import { describe, expect, test } from 'bun:test'

import { createCloudAPIRouter, type CloudActor, type CloudAPIEnvironment } from '#cloud/server'
import { Hono } from 'hono'
import { testClient } from 'hono/testing'

const actor: CloudActor = {
  userId: 'alice',
  email: 'alice@example.com',
  name: 'Alice'
}

async function notUsed(): Promise<never> {
  throw new Error('not used')
}

function services() {
  return {
    collaboration: {
      issueUserTicket: async () => {
        throw new Error('not used')
      },
      startChangesRoom: notUsed,
      issueThreadsTicket: async () => {
        throw new Error('not used')
      },
      issueShareTicket: async () => {
        throw new Error('not used')
      }
    },
    documents: {
      cleanupExpiredUploads: async () => 0,
      list: async () => [],
      listShared: async () => [],
      trash: { list: async () => [], restore: notUsed, purge: notUsed },
      usage: async () => ({ bytesUsed: 0, objectCount: 0, documentCount: 0 }),
      access: async () => ({
        permission: 'edit' as const,
        canManageSharing: true,
        sources: ['owner' as const]
      }),
      downloadShared: async () => {
        throw new Error('not used')
      },
      downloadRetained: async () => {
        throw new Error('not used')
      },
      download: async () => {
        throw new Error('not used')
      },
      remove: async () => undefined,
      create: async () => {
        throw new Error('not used')
      },
      createUpload: async () => {
        throw new Error('not used')
      },
      requestImageUploads: async () => {
        throw new Error('not used')
      },
      commitImageUploads: async () => {
        throw new Error('not used')
      },
      imageLinks: async () => {
        throw new Error('not used')
      },
      imageLinksShared: async () => {
        throw new Error('not used')
      },
      commitUpload: async () => {
        throw new Error('not used')
      }
    },
    versions: {
      list: notUsed,
      save: notUsed,
      update: notUsed,
      download: notUsed,
      namedSharedIn: notUsed,
      downloadNamedShared: notUsed,
      restore: notUsed,
      duplicate: notUsed
    },
    threads: {
      access: {
        access: async () => ({ visible: true, visibility: 'editors' as const, canChange: true }),
        setVisibility: notUsed
      },
      inbox: { post: notUsed, list: notUsed, read: notUsed, cleanupOld: notUsed },
      attachments: { keep: notUsed },
      agents: {
        forMember: notUsed,
        forDocument: notUsed,
        put: notUsed,
        remove: notUsed,
        seed: notUsed,
        setDefault: notUsed
      }
    },
    comments: {
      forMember: notUsed,
      forShare: notUsed,
      importThreads: notUsed,
      markRead: notUsed,
      people: notUsed,
      notificationSettings: notUsed,
      setNotificationSettings: notUsed,
      list: notUsed,
      get: notUsed,
      createThread: notUsed,
      updateThread: notUsed,
      deleteThread: notUsed,
      reply: notUsed,
      updateComment: notUsed,
      deleteComment: notUsed
    },
    community: {
      enabled: false,
      list: notUsed,
      download: notUsed,
      imageLinks: notUsed,
      thumbnail: notUsed
    },
    reports: { file: notUsed },
    sharing: {
      userProfile: async () => null,
      listShares: async () => [],
      createShare: async () => {
        throw new Error('not used')
      },
      updateShare: async () => {
        throw new Error('not used')
      },
      rotateShare: async () => {
        throw new Error('not used')
      },
      revokeShare: async () => undefined,
      resolveShare: async () => {
        throw new Error('not used')
      },
      listGrants: async () => [],
      putGrant: async () => {
        throw new Error('not used')
      },
      revokeGrant: async () => undefined,
      listInvitations: async () => [],
      createInvitation: async () => {
        throw new Error('not used')
      },
      createInvitationContinuation: async () => {
        throw new Error('not used')
      },
      consumeInvitationContinuation: async () => {
        throw new Error('not used')
      },
      previewInvitation: async () => {
        throw new Error('not used')
      },
      acceptInvitation: async () => {
        throw new Error('not used')
      },
      revokeInvitation: async () => undefined
    },
    workspaces: {
      list: async () => [],
      get: async () => undefined,
      create: async () => {
        throw new Error('not used')
      },
      ensurePersonal: async () => undefined
    },
    workspaceMembers: {
      rename: notUsed,
      list: notUsed,
      invite: notUsed,
      revokeInvitation: notUsed,
      resendInvitation: notUsed,
      updateRole: notUsed,
      remove: notUsed,
      delete: notUsed,
      preview: async () => null,
      accept: async () => null
    }
  }
}

describe('createCloudAPIRouter', () => {
  test('exposes API-relative routes independently from deployment assembly', async () => {
    const router = createCloudAPIRouter(services())
    const app = new Hono<CloudAPIEnvironment>()
      .use('*', async (context, next) => {
        context.set('actor', actor)
        await next()
      })
      .route('/', router)

    const client = testClient(app)
    const session = await client.session.$get()
    expect(session.status).toBe(200)
    expect(await session.json()).toEqual({ user: actor })

    const workspaces = await client.workspaces.$get()
    expect(workspaces.status).toBe(200)
    expect(await workspaces.json()).toEqual({ workspaces: [] })
  })

  test("reaches a document's thread access apart from its comment threads (fork)", async () => {
    const router = createCloudAPIRouter(services())
    const app = new Hono<CloudAPIEnvironment>()
      .use('*', async (context, next) => {
        context.set('actor', actor)
        await next()
      })
      .route('/', router)
    const documentId = crypto.randomUUID()
    const access = await testClient(app).documents[':documentId']['thread-access'].$get({
      param: { documentId }
    })
    expect(access.status).toBe(200)
    expect(await access.json()).toEqual({
      threads: { visible: true, visibility: 'editors', canChange: true }
    })
  })
})
