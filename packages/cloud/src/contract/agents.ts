import * as v from 'valibot'

/*
 * A workspace's agents (fork, docs/06 §1.5, issue #5): one definition of each agent the
 * workspace's documents use, which every document of it shares. Cloud keeps the definition as
 * the app hands it, checking only what it relies on: an ID, a name to tell agents apart by, and
 * a size. The app reads the rest as its own agent definition.
 */

/** The longest definition Cloud keeps, as JSON. */
export const WORKSPACE_AGENT_MAX_BYTES = 64 * 1024
/** The most agents one workspace keeps. */
export const WORKSPACE_AGENTS_MAX = 64

export const workspaceAgentIdSchema = v.pipe(v.string(), v.regex(/^a_[0-9a-f]{8}$/))

/** One agent's definition, with whatever else the app puts in it. */
export const workspaceAgentSchema = v.pipe(
  v.looseObject({
    id: workspaceAgentIdSchema,
    name: v.pipe(v.string(), v.regex(/^[a-z0-9_-]{2,32}$/))
  }),
  v.check(
    (agent) => new TextEncoder().encode(JSON.stringify(agent)).length <= WORKSPACE_AGENT_MAX_BYTES,
    'The agent definition is too large'
  )
)
export type WorkspaceAgent = v.InferOutput<typeof workspaceAgentSchema>

/** A workspace's agents, as one of its documents or its members read them. */
export const workspaceAgentsSchema = v.object({
  agents: v.array(workspaceAgentSchema),
  /** The agent a new thread starts with, unless its window chooses another. */
  defaultAgent: v.nullable(workspaceAgentIdSchema),
  /** Whether the workspace was given its first agents; until then the app gives them once. */
  seeded: v.boolean(),
  /** Whether this person may change them: the workspace's admins and editors. */
  canEdit: v.boolean()
})
export type WorkspaceAgents = v.InferOutput<typeof workspaceAgentsSchema>
export const workspaceAgentsResponseSchema = v.object({ agents: workspaceAgentsSchema })

/** Saves one agent, new or changed (`PUT /workspaces/:id/agents/:agentId`). */
export const putWorkspaceAgentSchema = v.object({ agent: workspaceAgentSchema })

/** The workspace's first agents, given once (`POST /workspaces/:id/agents/seed`). */
export const seedWorkspaceAgentsSchema = v.object({
  agents: v.pipe(v.array(workspaceAgentSchema), v.maxLength(WORKSPACE_AGENTS_MAX)),
  defaultAgent: v.nullable(workspaceAgentIdSchema)
})

/** The agent a workspace's new threads start with (`PATCH /workspaces/:id/agents`). */
export const updateWorkspaceAgentsSchema = v.object({
  defaultAgent: v.nullable(workspaceAgentIdSchema)
})
