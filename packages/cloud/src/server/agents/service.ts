import type { WorkspaceAgent, WorkspaceAgents, WorkspaceRole } from '#cloud/contract'
import { workspaceAgentSchema } from '#cloud/contract'
import type { CloudDatabase } from '#cloud/server/db'
import { resolveDocumentAccess } from '#cloud/server/documents/access'
import { DocumentNotFoundError } from '#cloud/server/documents/errors'
import { readsThreads } from '#cloud/server/threads/access'
import type { Kysely } from 'kysely'
import * as v from 'valibot'

/*
 * A workspace's agents (fork, docs/06 §1.5): every member reads them, and so does everyone who
 * may read the threads of one of its documents, who may be no member; its admins and editors
 * change them.
 */

/** No such workspace for this person: they are not a member of it. */
export class WorkspaceAgentsNotFoundError extends Error {
  constructor() {
    super('No such workspace')
    this.name = 'WorkspaceAgentsNotFoundError'
  }
}

/** Only a workspace's admins and editors change its agents. */
export class WorkspaceAgentsForbiddenError extends Error {
  constructor() {
    super('Only the workspace’s admins and editors can change its agents')
    this.name = 'WorkspaceAgentsForbiddenError'
  }
}

/** Another of the workspace's agents has the name: names tell agents apart in `@` mentions. */
export class WorkspaceAgentNameTakenError extends Error {
  constructor(readonly agentName: string) {
    super(`Another agent is called ${agentName}`)
    this.name = 'WorkspaceAgentNameTakenError'
  }
}

/** The agent the default would name is not one of the workspace's. */
export class WorkspaceAgentMissingError extends Error {
  constructor() {
    super('No such agent in the workspace')
    this.name = 'WorkspaceAgentMissingError'
  }
}

const editors: ReadonlySet<WorkspaceRole> = new Set(['admin', 'editor'])

/** A definition as the column gives it back: parsed by most drivers, text by some. */
function definitionOf(value: unknown): WorkspaceAgent | null {
  const parsed = v.safeParse(
    workspaceAgentSchema,
    typeof value === 'string' ? JSON.parse(value) : value
  )
  return parsed.success ? parsed.output : null
}

export function createWorkspaceAgentService(database: Kysely<CloudDatabase>) {
  async function roleIn(userId: string, workspaceId: string): Promise<WorkspaceRole | undefined> {
    const row = await database
      .selectFrom('workspaceMember')
      .select('role')
      .where('workspaceId', '=', workspaceId)
      .where('userId', '=', userId)
      .executeTakeFirst()
    return row?.role
  }

  async function requireEditor(userId: string, workspaceId: string): Promise<void> {
    const role = await roleIn(userId, workspaceId)
    if (!role) throw new WorkspaceAgentsNotFoundError()
    if (!editors.has(role)) throw new WorkspaceAgentsForbiddenError()
  }

  async function read(workspaceId: string, canEdit: boolean): Promise<WorkspaceAgents> {
    const workspace = await database
      .selectFrom('workspace')
      .select(['agentsSeededAt', 'defaultAgent'])
      .where('id', '=', workspaceId)
      .executeTakeFirst()
    if (!workspace) throw new WorkspaceAgentsNotFoundError()
    const rows = await database
      .selectFrom('workspaceAgent')
      .select('definition')
      .where('workspaceId', '=', workspaceId)
      .orderBy('name')
      .execute()
    // A definition that no longer reads as one is left out rather than failing the rest.
    const agents = rows.flatMap((row) => definitionOf(row.definition) ?? [])
    return {
      agents,
      defaultAgent: workspace.defaultAgent,
      seeded: workspace.agentsSeededAt !== null,
      canEdit
    }
  }

  async function nameTaken(workspaceId: string, agent: WorkspaceAgent): Promise<boolean> {
    const row = await database
      .selectFrom('workspaceAgent')
      .select('id')
      .where('workspaceId', '=', workspaceId)
      .where('name', '=', agent.name)
      .where('id', '!=', agent.id)
      .executeTakeFirst()
    return row !== undefined
  }

  return {
    /** The workspace's agents, as one of its members reads them. */
    async forMember(userId: string, workspaceId: string): Promise<WorkspaceAgents> {
      const role = await roleIn(userId, workspaceId)
      if (!role) throw new WorkspaceAgentsNotFoundError()
      return read(workspaceId, editors.has(role))
    },

    /** The agents of the document's workspace, for someone who may read the document's threads. */
    async forDocument(userId: string, documentId: string): Promise<WorkspaceAgents> {
      if (!(await readsThreads(database, userId, documentId))) throw new DocumentNotFoundError()
      const access = await resolveDocumentAccess(database, userId, documentId)
      const document = await database
        .selectFrom('document')
        .select('workspaceId')
        .where('id', '=', documentId)
        .executeTakeFirst()
      if (!access || !document) throw new DocumentNotFoundError()
      const role = await roleIn(userId, document.workspaceId)
      return read(document.workspaceId, role !== undefined && editors.has(role))
    },

    /** Saves one agent, new or changed. */
    async put(
      userId: string,
      workspaceId: string,
      agent: WorkspaceAgent
    ): Promise<WorkspaceAgents> {
      await requireEditor(userId, workspaceId)
      if (await nameTaken(workspaceId, agent)) throw new WorkspaceAgentNameTakenError(agent.name)
      await database
        .insertInto('workspaceAgent')
        .values({
          workspaceId,
          id: agent.id,
          name: agent.name,
          definition: agent,
          updatedBy: userId
        })
        .onConflict((conflict) =>
          conflict.columns(['workspaceId', 'id']).doUpdateSet({
            name: agent.name,
            definition: agent,
            updatedBy: userId,
            updatedAt: new Date()
          })
        )
        .execute()
      return read(workspaceId, true)
    },

    /** Removes one agent; a default that named it names none. */
    async remove(userId: string, workspaceId: string, agentId: string): Promise<WorkspaceAgents> {
      await requireEditor(userId, workspaceId)
      await database.transaction().execute(async (transaction) => {
        await transaction
          .deleteFrom('workspaceAgent')
          .where('workspaceId', '=', workspaceId)
          .where('id', '=', agentId)
          .execute()
        await transaction
          .updateTable('workspace')
          .set({ defaultAgent: null })
          .where('id', '=', workspaceId)
          .where('defaultAgent', '=', agentId)
          .execute()
      })
      return read(workspaceId, true)
    },

    /**
     * Gives the workspace its first agents, once: a workspace already given them keeps its own,
     * so two apps that each give them give them once.
     */
    async seed(
      userId: string,
      workspaceId: string,
      seed: { agents: WorkspaceAgent[]; defaultAgent: string | null }
    ): Promise<WorkspaceAgents> {
      await requireEditor(userId, workspaceId)
      await database.transaction().execute(async (transaction) => {
        const claimed = await transaction
          .updateTable('workspace')
          .set({ agentsSeededAt: new Date() })
          .where('id', '=', workspaceId)
          .where('agentsSeededAt', 'is', null)
          .returning('id')
          .executeTakeFirst()
        if (!claimed) return
        const names = new Set<string>()
        const agents = seed.agents.filter(
          (agent) => !names.has(agent.name) && names.add(agent.name)
        )
        if (agents.length > 0)
          await transaction
            .insertInto('workspaceAgent')
            .values(
              agents.map((agent) => ({
                workspaceId,
                id: agent.id,
                name: agent.name,
                definition: agent,
                updatedBy: userId
              }))
            )
            .onConflict((conflict) => conflict.doNothing())
            .execute()
        const defaultAgent = agents.some((agent) => agent.id === seed.defaultAgent)
          ? seed.defaultAgent
          : null
        await transaction
          .updateTable('workspace')
          .set({ defaultAgent })
          .where('id', '=', workspaceId)
          .execute()
      })
      return read(workspaceId, true)
    },

    /** Sets the agent a new thread starts with, or none. */
    async setDefault(
      userId: string,
      workspaceId: string,
      defaultAgent: string | null
    ): Promise<WorkspaceAgents> {
      await requireEditor(userId, workspaceId)
      if (defaultAgent !== null) {
        const known = await database
          .selectFrom('workspaceAgent')
          .select('id')
          .where('workspaceId', '=', workspaceId)
          .where('id', '=', defaultAgent)
          .executeTakeFirst()
        if (!known) throw new WorkspaceAgentMissingError()
      }
      await database
        .updateTable('workspace')
        .set({ defaultAgent })
        .where('id', '=', workspaceId)
        .execute()
      return read(workspaceId, true)
    }
  }
}

export type WorkspaceAgentService = ReturnType<typeof createWorkspaceAgentService>
