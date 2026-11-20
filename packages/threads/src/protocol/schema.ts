import * as v from 'valibot'

/** The version of the app ↔ Companion protocol; both sides refuse a different one (03 §2.1). */
export const PROTOCOL_VERSION = 1

const idSchema = v.union([v.string(), v.number()])

/** The first frame a connection sends, carrying the token the ready line printed. */
export const registerFrameSchema = v.object({
  type: v.literal('register'),
  token: v.pipe(v.string(), v.minLength(1), v.maxLength(256))
})

export const rpcRequestSchema = v.object({
  jsonrpc: v.literal('2.0'),
  id: idSchema,
  method: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  params: v.optional(v.unknown())
})
export type RPCRequest = v.InferOutput<typeof rpcRequestSchema>

export const rpcResponseSchema = v.union([
  v.object({ jsonrpc: v.literal('2.0'), id: idSchema, result: v.unknown() }),
  v.object({
    jsonrpc: v.literal('2.0'),
    id: v.nullable(idSchema),
    error: v.object({ code: v.number(), message: v.string(), data: v.optional(v.unknown()) })
  })
])
export type RPCResponse = v.InferOutput<typeof rpcResponseSchema>

export const helloParamsSchema = v.object({
  protocol: v.pipe(v.number(), v.integer()),
  appVersion: v.pipe(v.string(), v.maxLength(64)),
  peerId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  userName: v.pipe(v.string(), v.maxLength(128)),
  documentIds: v.pipe(v.array(v.pipe(v.string(), v.maxLength(128))), v.maxLength(64))
})
export type HelloParams = v.InferOutput<typeof helloParamsSchema>

export const cliStatusSchema = v.object({
  found: v.boolean(),
  version: v.optional(v.string()),
  loggedIn: v.boolean(),
  /** The plan's name only (`max`, `pro`); never an e-mail address or account ID (01 FR-H05). */
  plan: v.optional(v.string())
})
export type CLIStatus = v.InferOutput<typeof cliStatusSchema>

export const helloResultSchema = v.object({
  protocol: v.number(),
  companionVersion: v.string(),
  clis: v.object({ claude: cliStatusSchema, codex: cliStatusSchema }),
  limits: v.object({ maxParallel: v.number() })
})
export type HelloResult = v.InferOutput<typeof helloResultSchema>
