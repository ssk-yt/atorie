import * as v from 'valibot'

import { cliNameSchema } from '../schema'

/* What the app and the Companion tell each other as they meet: `companion.hello` (03 §2.4). */

export const helloParamsSchema = v.object({
  protocol: v.pipe(v.number(), v.integer()),
  appVersion: v.pipe(v.string(), v.maxLength(64)),
  peerId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  userName: v.pipe(v.string(), v.maxLength(128)),
  documentIds: v.pipe(v.array(v.pipe(v.string(), v.maxLength(128))), v.maxLength(64))
})
export type HelloParams = v.InferOutput<typeof helloParamsSchema>

/** Where a CLI is, on a Windows computer: its own, or inside its WSL. */
export const cliPlaceSchema = v.picklist(['here', 'wsl'])
export type CLIPlace = v.InferOutput<typeof cliPlaceSchema>

export const cliStatusSchema = v.object({
  found: v.boolean(),
  version: v.optional(v.string()),
  loggedIn: v.boolean(),
  /** The plan's name only (`max`, `pro`); never an e-mail address or account ID (01 FR-H05). */
  plan: v.optional(v.string()),
  /** Whether it signs in with an API key (`ANTHROPIC_API_KEY`) rather than a plan (01 FR-G03). */
  apiKey: v.optional(v.boolean()),
  /** `wsl` for the one inside WSL, which threads then run on. */
  place: v.optional(cliPlaceSchema)
})
export type CLIStatus = v.InferOutput<typeof cliStatusSchema>
/** What each coding agent is on the Companion's machine. */
export const cliStatusesSchema = v.object({
  claude: cliStatusSchema,
  codex: cliStatusSchema,
  /** Left out by a Companion older than it, and while it takes long to answer (`companion.clis`). */
  agy: v.optional(cliStatusSchema)
})
export type CLIStatuses = v.InferOutput<typeof cliStatusesSchema>

const BRIDGE_URL = /^(ws:\/\/127\.0\.0\.1:\d{2,5}|wss:\/\/[\w.-]+:\d{2,5}\/bridge)$/
export const helloResultSchema = v.object({
  protocol: v.number(),
  companionVersion: v.string(),
  clis: cliStatusesSchema,
  limits: v.object({ maxParallel: v.number(), maxFrameBytes: v.optional(v.number()) }),
  /** The name of the computer the Companion runs on; Companions built before it leave it out. */
  machine: v.optional(v.string()),
  /** Its operating system as Node names it (`win32`, `darwin`, `linux`), for install steps. */
  platform: v.optional(v.string()),
  /** Whether this Windows has a WSL, whose CLIs threads and headless Atorie can use too. */
  wsl: v.optional(v.boolean()),
  /**
   * The program that is headless Atorie when run with `mcp`, for a person's own coding agent to
   * start (`server/agent-command.ts`); none from a Companion run from the repository.
   */
  agentCommand: v.optional(v.pipe(v.string(), v.maxLength(1000))),
  /**
   * The MCP server a Companion serves for an editor with none of its own: where the editor joins
   * it, here or behind the gate, and its token. `companion.useBridge` says the editor joined.
   */
  bridge: v.optional(
    v.object({
      url: v.pipe(v.string(), v.regex(BRIDGE_URL)),
      token: v.pipe(v.string(), v.regex(/^[0-9a-f]{32,128}$/))
    })
  )
})
/** The person's own coding agents and headless Atorie (`agentAccess.*`, `clis/agent-mcp.ts`). */
export const agentAccessParamsSchema = v.object({
  cli: v.optional(cliNameSchema, 'claude'),
  place: v.optional(cliPlaceSchema, 'here')
})
/** `clis.where`: the CLIs Windows has, and those inside its WSL. */
export const clisWhereSchema = v.object({
  here: v.array(cliNameSchema),
  wsl: v.array(cliNameSchema)
})
export type CLIsWhere = v.InferOutput<typeof clisWhereSchema>
/** `clis.choose`: which of the two a thread runs on. */
export const clisChooseParamsSchema = v.object({ cli: cliNameSchema, place: cliPlaceSchema })
export const clisChooseResultSchema = v.object({ status: cliStatusSchema })
export const agentAccessSchema = v.object({ state: v.picklist(['added', 'not-added', 'other']) })
export type AgentAccess = v.InferOutput<typeof agentAccessSchema>
export const agentAccessToolsParamsSchema = v.object({
  disabledTools: v.pipe(v.array(v.pipe(v.string(), v.regex(/^\w{1,64}$/))), v.maxLength(500))
})

export type HelloResult = v.InferOutput<typeof helloResultSchema>
