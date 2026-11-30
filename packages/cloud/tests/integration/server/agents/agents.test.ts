import { afterEach, describe, expect, test } from 'bun:test'

import { createCloudTestDatabase } from '#cloud-tests/helpers/database'
import type { WorkspaceAgent } from '#cloud/contract'
import {
  createWorkspaceAgentService,
  WorkspaceAgentNameTakenError,
  WorkspaceAgentsForbiddenError,
  WorkspaceAgentsNotFoundError
} from '#cloud/server/agents'
import { DocumentNotFoundError } from '#cloud/server/documents'
import { createThreadAccessService } from '#cloud/server/threads'

const opened: { close(): Promise<void> }[] = []
afterEach(async () => {
  for (const runtime of opened.splice(0)) await runtime.close()
})

const agent = (id: string, name: string, instructions = 'Lay it out.'): WorkspaceAgent => ({
  id,
  name,
  instructions,
  model: 'opus'
})

/** A workspace where Ana runs it, Ben only views, Cy edits, and Dee is someone else entirely. */
async function seed() {
  const runtime = await createCloudTestDatabase()
  opened.push(runtime)
  const people = {
    ana: crypto.randomUUID(),
    ben: crypto.randomUUID(),
    cy: crypto.randomUUID(),
    dee: crypto.randomUUID()
  }
  await runtime.database
    .insertInto('user')
    .values(
      Object.entries(people).map(([name, id]) => ({
        id,
        name,
        email: `${name}@example.com`,
        emailVerified: true,
        image: null
      }))
    )
    .execute()
  const workspaceId = crypto.randomUUID()
  const documentId = crypto.randomUUID()
  await runtime.database
    .insertInto('workspace')
    .values({
      id: workspaceId,
      name: 'Studio',
      slug: `studio-${workspaceId}`,
      createdBy: people.ana,
      ownerId: people.ana
    })
    .execute()
  await runtime.database
    .insertInto('workspaceMember')
    .values([
      { workspaceId, userId: people.ana, role: 'admin' },
      { workspaceId, userId: people.ben, role: 'viewer' },
      { workspaceId, userId: people.cy, role: 'editor' }
    ])
    .execute()
  await runtime.database
    .insertInto('document')
    .values({ id: documentId, workspaceId, name: 'Homepage', createdBy: people.ana })
    .execute()
  return {
    people,
    workspaceId,
    documentId,
    agents: createWorkspaceAgentService(runtime.database),
    access: createThreadAccessService(runtime.database)
  }
}

describe('a workspace’s agents (docs/06 §1.5)', () => {
  test('are given once: a second app’s first agents give way to the first’s', async () => {
    const { agents, people, workspaceId } = await seed()
    const fresh = await agents.forMember(people.ben, workspaceId)
    expect(fresh).toEqual({ agents: [], defaultAgent: null, seeded: false, canEdit: false })

    const first = await agents.seed(people.ana, workspaceId, {
      agents: [agent('a_00000001', 'designer'), agent('a_00000002', 'critic')],
      defaultAgent: 'a_00000001'
    })
    expect(first.agents.map((each) => each.name)).toEqual(['critic', 'designer'])
    expect(first).toMatchObject({ defaultAgent: 'a_00000001', seeded: true, canEdit: true })

    const again = await agents.seed(people.cy, workspaceId, {
      agents: [agent('a_00000009', 'writer')],
      defaultAgent: 'a_00000009'
    })
    expect(again.agents.map((each) => each.name)).toEqual(['critic', 'designer'])
    expect(again.defaultAgent).toBe('a_00000001')
  })

  test('keep the whole definition, and only admins and editors change them', async () => {
    const { agents, people, workspaceId } = await seed()
    await agents.put(people.cy, workspaceId, agent('a_00000001', 'designer', 'Use the grid.'))
    const read = await agents.forMember(people.ben, workspaceId)
    expect(read.agents).toEqual([agent('a_00000001', 'designer', 'Use the grid.')])

    // A rename keeps the agent; changing it again keeps one row.
    await agents.put(people.ana, workspaceId, agent('a_00000001', 'stylist', 'Use the grid.'))
    expect((await agents.forMember(people.ana, workspaceId)).agents.map((a) => a.name)).toEqual([
      'stylist'
    ])

    expect(
      agents.put(people.ben, workspaceId, agent('a_00000002', 'critic'))
    ).rejects.toBeInstanceOf(WorkspaceAgentsForbiddenError)
    expect(agents.forMember(people.dee, workspaceId)).rejects.toBeInstanceOf(
      WorkspaceAgentsNotFoundError
    )
  })

  test('tell agents apart by name, and a default goes with the agent it named', async () => {
    const { agents, people, workspaceId } = await seed()
    await agents.put(people.ana, workspaceId, agent('a_00000001', 'designer'))
    await agents.put(people.ana, workspaceId, agent('a_00000002', 'critic'))
    expect(
      agents.put(people.ana, workspaceId, agent('a_00000002', 'designer'))
    ).rejects.toBeInstanceOf(WorkspaceAgentNameTakenError)

    await agents.setDefault(people.cy, workspaceId, 'a_00000002')
    const removed = await agents.remove(people.cy, workspaceId, 'a_00000002')
    expect(removed.agents.map((each) => each.name)).toEqual(['designer'])
    expect(removed.defaultAgent).toBeNull()
  })

  test('are read through a document by whoever may read its threads', async () => {
    const { agents, access, people, workspaceId, documentId } = await seed()
    await agents.put(people.ana, workspaceId, agent('a_00000001', 'designer'))
    expect((await agents.forDocument(people.cy, documentId)).canEdit).toBe(true)
    // A viewer reads the threads once they are shown to viewers.
    expect(agents.forDocument(people.ben, documentId)).rejects.toBeInstanceOf(DocumentNotFoundError)
    await access.setVisibility(people.ana, documentId, 'viewers')
    const viewer = await agents.forDocument(people.ben, documentId)
    expect(viewer).toMatchObject({ canEdit: false, defaultAgent: null })
    expect(viewer.agents.map((each) => each.name)).toEqual(['designer'])
    expect(agents.forDocument(people.dee, documentId)).rejects.toBeInstanceOf(DocumentNotFoundError)
  })
})
