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

/**
 * Where the app's editor serves OpenPencil's MCP tools, for a Companion started without a server
 * of its own (`companion.useEditor`), such as one on a person's own machine beside a remote editor.
 */
export const companionUseEditorParamsSchema = v.object({
  mcpUrl: v.pipe(v.string(), v.url(), v.maxLength(500)),
  mcpToken: v.nullable(v.pipe(v.string(), v.maxLength(500)))
})

export const cliStatusSchema = v.object({
  found: v.boolean(),
  version: v.optional(v.string()),
  loggedIn: v.boolean(),
  /** The plan's name only (`max`, `pro`); never an e-mail address or account ID (01 FR-H05). */
  plan: v.optional(v.string()),
  /** Whether it signs in with an API key (`ANTHROPIC_API_KEY`) rather than a plan (01 FR-G03). */
  apiKey: v.optional(v.boolean())
})
export type CLIStatus = v.InferOutput<typeof cliStatusSchema>

const BRIDGE_URL = /^(ws:\/\/127\.0\.0\.1:\d{2,5}|wss:\/\/[\w.-]+:\d{2,5}\/bridge)$/
export const helloResultSchema = v.object({
  protocol: v.number(),
  companionVersion: v.string(),
  clis: v.object({ claude: cliStatusSchema, codex: cliStatusSchema }),
  limits: v.object({ maxParallel: v.number(), maxFrameBytes: v.optional(v.number()) }),
  /** The name of the computer the Companion runs on; Companions built before it leave it out. */
  machine: v.optional(v.string()),
  /** Its operating system as Node names it (`win32`, `darwin`, `linux`), for install steps. */
  platform: v.optional(v.string()),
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
export type HelloResult = v.InferOutput<typeof helloResultSchema>

// ── Shared thread data (04 §1). The app keeps these in the threads sync room; the Companion
// reads and writes them only through `data.*` requests. ────────────────────────────────────

const THREAD_ID = /^t_[0-9a-f]{16}$/
const RUN_ID = /^r_[0-9a-f]{8}$/
const AGENT_ID = /^a_[0-9a-f]{8}$/
export const shortText = (max: number) => v.pipe(v.string(), v.maxLength(max))

export const threadIdSchema = v.pipe(v.string(), v.regex(THREAD_ID))
export const runIdSchema = v.pipe(v.string(), v.regex(RUN_ID))

/** A thread's lock (04 §1.2 `runner`): the page that holds it, and the run it holds it for. */
export const runnerSchema = v.object({
  peer: shortText(128),
  user: shortText(128),
  since: v.string(),
  run: v.optional(runIdSchema),
  /** The holder's Cloud account, for the inbox to reach them (03 §5.3). */
  account: v.optional(shortText(128))
})
export type ThreadRunner = v.InferOutput<typeof runnerSchema>
export const agentIdSchema = v.pipe(v.string(), v.regex(AGENT_ID))

export const threadStateSchema = v.picklist([
  'pending',
  'active',
  'awaitingInput',
  'complete',
  'error',
  'readOnly',
  'closed'
])
export type ThreadState = v.InferOutput<typeof threadStateSchema>

export const threadOriginSchema = v.variant('kind', [
  v.object({ kind: v.literal('user'), by: shortText(128) }),
  v.object({ kind: v.literal('comment'), thread: shortText(128), entry: shortText(128) }),
  v.object({ kind: v.literal('thread'), thread: threadIdSchema })
])
export type ThreadOrigin = v.InferOutput<typeof threadOriginSchema>

export const permissionModeSchema = v.picklist(['auto', 'ask', 'plan'])
export type PermissionMode = v.InferOutput<typeof permissionModeSchema>

export const runSettingsSchema = v.object({
  model: v.optional(shortText(128)),
  effort: v.optional(shortText(32)),
  mode: v.optional(permissionModeSchema)
})
export type RunSettings = v.InferOutput<typeof runSettingsSchema>

export const cliNameSchema = v.picklist(['claude', 'codex'])
export type CLIName = v.InferOutput<typeof cliNameSchema>

export const threadRecordSchema = v.object({
  id: threadIdSchema,
  agent: agentIdSchema,
  /** The agent's name when the thread started, shown if the agent is deleted. */
  agentName: shortText(32),
  anchors: v.pipe(v.array(shortText(128)), v.maxLength(64)),
  /** The page it was started on, where its agent works and its window shows (fork). */
  page: v.optional(shortText(128)),
  title: shortText(200),
  summary: v.optional(shortText(2000)),
  /**
   * How the agent said its run ends (`set_thread_summary`), for the Companion to use when it does
   * and then clear: awaiting the person, or done.
   */
  endState: v.optional(v.picklist(['complete', 'awaitingInput'])),
  state: threadStateSchema,
  stateReason: v.optional(shortText(200)),
  origin: threadOriginSchema,
  runner: v.optional(runnerSchema),
  /** The last takeover (03 §2.7): the run taken from, and the last line the taker had. */
  takenOver: v.optional(v.object({ run: runIdSchema, after: v.optional(shortText(128)) })),
  cli: cliNameSchema,
  settings: runSettingsSchema,
  sessions: v.object({
    claude: v.optional(v.object({ id: v.pipe(v.string(), v.uuid()) })),
    codex: v.optional(v.object({ id: shortText(128) }))
  }),
  archived: v.optional(v.object({ by: shortText(128), at: v.string() })),
  /** What the thread's runs used, and how full its context was after the last one (05 §5.5). */
  usage: v.optional(
    v.object({
      inputTokens: v.number(),
      outputTokens: v.number(),
      costUsd: v.number(),
      runs: v.number(),
      contextUsed: v.optional(v.number()),
      contextWindow: v.optional(v.number())
    })
  ),
  createdBy: shortText(128),
  /** Its maker's Cloud account, in a Cloud document, for the inbox to reach them (03 §5.3). */
  createdByAccount: v.optional(shortText(128)),
  createdAt: v.string(),
  updatedAt: v.string()
})
export type ThreadRecord = v.InferOutput<typeof threadRecordSchema>

export const threadPatchSchema = v.partial(
  v.omit(threadRecordSchema, ['id', 'createdAt', 'createdBy'])
)
export type ThreadPatch = v.InferOutput<typeof threadPatchSchema>

/** Fields a patch removes: JSON carries no `undefined`, so removing one is said outright. */
export const threadClearableSchema = v.picklist([
  'runner',
  'stateReason',
  'archived',
  'summary',
  'endState'
])
export type ThreadClearable = v.InferOutput<typeof threadClearableSchema>

/** `data.thread.patch`: set `patch`, then remove `clear`. */
export const threadPatchParamsSchema = v.object({
  documentId: shortText(128),
  id: threadIdSchema,
  patch: threadPatchSchema,
  clear: v.optional(v.array(threadClearableSchema), []),
  /** Written only while this run holds the thread's lock; otherwise refused with `-32006`. */
  run: v.optional(runIdSchema)
})

/** The most one transcript line may hold; larger tool results go out as blobs (06 §1.4). */
export const MAX_LINE_BYTES = 256 * 1024

export const outgoingMessageSchema = v.object({
  text: shortText(20_000),
  images: v.optional(v.array(v.object({ sha256: shortText(64), mediaType: shortText(64) }))),
  files: v.optional(
    v.array(
      v.object({
        name: shortText(255),
        sha256: shortText(64),
        mediaType: shortText(128),
        bytes: v.number()
      })
    )
  ),
  layers: v.optional(v.pipe(v.array(shortText(128)), v.maxLength(256))),
  comments: v.optional(v.pipe(v.array(shortText(128)), v.maxLength(64)))
})
export type OutgoingMessage = v.InferOutput<typeof outgoingMessageSchema>

/** Where a message from another thread came from, and how many agents passed it on (04 §4.5). */
export const viaSchema = v.object({
  thread: threadIdSchema,
  hop: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100))
})
export type Via = v.InferOutput<typeof viaSchema>

/** What started a run (04 §1.4): a person, a comment's mention, or another thread's message. */
export const runTriggerSchema = v.picklist(['user', 'mention', 'message', 'resume'])
export type RunTrigger = v.InferOutput<typeof runTriggerSchema>

/** One line of a CLI's session as the threads share it (04 §1.3): the raw line, uninterpreted. */
export const transcriptLineSchema = v.object({
  uuid: shortText(128),
  cli: cliNameSchema,
  type: v.picklist(['user', 'assistant', 'system', 'summary']),
  runId: v.optional(runIdSchema),
  author: v.optional(shortText(128)),
  /** A message another thread's agent sent: from which thread, after how many hops. */
  via: v.optional(viaSchema),
  ts: v.string(),
  raw: v.pipe(v.string(), v.maxLength(MAX_LINE_BYTES)),
  images: v.optional(v.array(shortText(64))),
  attachments: v.optional(outgoingMessageSchema),
  /**
   * A line the Companion wrote, not the CLI: the app words it, and it never goes back to the CLI
   * on resume. `raw` holds an empty system entry.
   */
  notice: v.optional(
    v.variant('kind', [
      v.object({ kind: v.literal('modelFallback'), from: shortText(128), to: shortText(128) }),
      // A person's message whose run stopped before the CLI took it in: shown as theirs, never
      // part of the CLI's session (01 FR-H11).
      v.object({ kind: v.literal('unanswered') })
    ])
  )
})
export type TranscriptLine = v.InferOutput<typeof transcriptLineSchema>

/** `data.lines.append`: `run`, as for a patch, writes only while that run holds the lock. */
export const linesAppendParamsSchema = v.object({
  documentId: shortText(128),
  threadId: threadIdSchema,
  lines: v.array(transcriptLineSchema),
  run: v.optional(runIdSchema)
})

/** `data.lines.lost`: a run that lost its lock drops its lines after `after` (03 §2.7). */
export const linesLostParamsSchema = v.object({
  documentId: shortText(128),
  threadId: threadIdSchema,
  runId: runIdSchema,
  after: v.optional(shortText(128))
})

/**
 * One run of a thread (04 §1.4), as the threads share it. What it changed in the document is
 * kept on the machine that ran it, by run, since only the person who started a run takes it back
 * there (05 §6.1); the record says how much that is.
 */
export const runRecordSchema = v.object({
  id: runIdSchema,
  threadId: threadIdSchema,
  seq: v.number(),
  trigger: runTriggerSchema,
  startedBy: shortText(128),
  startedAt: v.string(),
  endedAt: v.optional(v.string()),
  result: v.optional(v.picklist(['success', 'error', 'interrupted', 'maxTurns', 'budget'])),
  changes: v.object({
    /** The layers and variables it changed. */
    count: v.number(),
    steps: v.number(),
    /** The peer whose machine keeps them. */
    keptBy: shortText(128)
  }),
  /** Tools it called that reach outside the thread; a run with any cannot be taken back. */
  outbound: v.array(shortText(64)),
  /** The thread's title and summary as the run found them, which taking it back restores. */
  threadBefore: v.optional(
    v.object({ title: shortText(200), summary: v.optional(shortText(2000)) })
  ),
  reverted: v.optional(v.object({ at: v.string(), by: shortText(128), conflicts: v.number() }))
})
export type RunRecord = v.InferOutput<typeof runRecordSchema>

export const agentDefSchema = v.object({
  id: agentIdSchema,
  name: v.pipe(v.string(), v.regex(/^[a-z0-9_-]{2,32}$/)),
  description: shortText(200),
  color: shortText(16),
  runtime: cliNameSchema,
  model: shortText(128),
  effort: shortText(32),
  mode: permissionModeSchema,
  abilities: v.array(
    v.picklist(['read', 'edit', 'export', 'comment', 'threads', 'codeLayers', 'eval'])
  ),
  skills: v.array(shortText(128)),
  orchestrates: v.boolean(),
  replyPolicy: v.picklist(['never', 'whenAsked', 'always']),
  maxTurns: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200)),
  instructions: shortText(20_000),
  updatedBy: shortText(128),
  updatedAt: v.string()
})
export type AgentDef = v.InferOutput<typeof agentDefSchema>

/** A document's thread rules, shared with everyone who edits it (04 §1.1 `threadConfig`). */
export const threadConfigSchema = v.object({
  /** How many times agents may pass a message on before a person speaks again (FR-D04). */
  maxHops: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10)),
  /** The agent a thread started with + gets. */
  defaultAgent: agentIdSchema,
  versionBeforeLargeRuns: v.boolean()
})
export type ThreadConfig = v.InferOutput<typeof threadConfigSchema>

// ── Methods the app calls (03 §2.4) ─────────────────────────────────────────────────────

/**
 * What the person may do with the document, as its Cloud room says (03 §2.8): only someone who
 * may edit it sends to its threads. A document not in Cloud is always `edit`.
 */
export const documentPermissionSchema = v.picklist(['view', 'edit'])

export const threadsCreateParamsSchema = v.object({
  documentId: shortText(128),
  id: threadIdSchema,
  agent: agentIdSchema,
  anchors: v.pipe(v.array(shortText(128)), v.maxLength(64)),
  page: v.optional(shortText(128)),
  origin: threadOriginSchema,
  title: shortText(200),
  author: shortText(128),
  firstMessage: outgoingMessageSchema,
  settings: v.optional(runSettingsSchema),
  trigger: v.optional(runTriggerSchema),
  via: v.optional(viaSchema),
  permission: v.optional(documentPermissionSchema),
  /** The sender's Cloud account, in a Cloud document. */
  account: v.optional(shortText(128))
})
export type ThreadsCreateParams = v.InferOutput<typeof threadsCreateParamsSchema>

export const threadsSendParamsSchema = v.object({
  documentId: shortText(128),
  id: threadIdSchema,
  author: shortText(128),
  message: outgoingMessageSchema,
  settings: v.optional(runSettingsSchema),
  /** `queue`: a thread running now takes the message once its run ends, rather than refusing. */
  mode: v.optional(v.picklist(['steer', 'queue'])),
  trigger: v.optional(runTriggerSchema),
  via: v.optional(viaSchema),
  permission: v.optional(documentPermissionSchema),
  /** The sender's Cloud account, in a Cloud document. */
  account: v.optional(shortText(128))
})
export type ThreadsSendParams = v.InferOutput<typeof threadsSendParamsSchema>

export const threadsInterruptParamsSchema = v.object({
  documentId: shortText(128),
  id: threadIdSchema
})

/**
 * The app took a thread's last exchange back and cut its transcript there (03 §2.4
 * `threads.rewind`): the thread's CLI ends, so the next run resumes from the shorter transcript.
 */
export const threadsRewindParamsSchema = threadsInterruptParamsSchema

/** A layer as a message's table names it (`canvas.layers.read`, 03 §2.5). */
export const layerSummarySchema = v.object({ id: v.string(), name: v.string(), type: v.string() })
export type LayerSummary = v.InferOutput<typeof layerSummarySchema>
export const layersReadResultSchema = v.object({ layers: v.array(layerSummarySchema) })

/** A comment as a message quotes it (`data.comments.read`, 03 §2.5). */
export const commentQuoteSchema = v.object({
  id: v.string(),
  author: v.string(),
  text: v.string(),
  layer: v.optional(v.string())
})
export type CommentQuote = v.InferOutput<typeof commentQuoteSchema>
export const commentsReadResultSchema = v.object({ comments: v.array(commentQuoteSchema) })

/** One model a CLI offers on this machine (03 §2.4 `models.list`). */
export const modelOptionSchema = v.object({
  /** The canonical model ID (`claude-opus-5-5`). */
  id: shortText(128),
  label: shortText(64),
  /** Short names the CLI also takes for it (`opus`). */
  aliases: v.array(shortText(64)),
  efforts: v.array(shortText(32)),
  defaultEffort: v.optional(shortText(32))
})
export type ModelOption = v.InferOutput<typeof modelOptionSchema>

export const modelsListParamsSchema = v.object({ cli: cliNameSchema })

/** Someone is typing in a thread: start its CLI now (03 §2.4 `threads.typing`). */
export const threadsTypingParamsSchema = v.object({
  documentId: shortText(128),
  id: threadIdSchema,
  typing: v.boolean()
})

/** Where a thread's window is, for how long its CLI stays up (03 §2.4 `ui.focus`). */
export const uiFocusParamsSchema = v.object({
  threadId: threadIdSchema,
  /** Its window is open, floating or in the dock. */
  open: v.boolean(),
  /** And on screen: not scrolled away, folded, or behind another tab. */
  visible: v.boolean(),
  /** Its composer has the focus. */
  focused: v.boolean()
})

/** This machine's settings the app may change (03 §2.4 `settings.set`). */
export const settingsSetParamsSchema = v.object({
  maxParallel: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10)))
})

/** The person's answer to a permission box (03 §2.4 `permission.respond`). */
export const permissionRespondParamsSchema = v.object({
  requestId: v.pipe(v.string(), v.regex(/^q_[0-9a-f]{8}$/)),
  behavior: v.picklist(['allow', 'deny']),
  message: v.optional(shortText(2000)),
  remember: v.optional(v.picklist(['once', 'thread']))
})
export type PermissionRespondParams = v.InferOutput<typeof permissionRespondParamsSchema>

// ── Notifications (03 §2.6) ─────────────────────────────────────────────────────────────

export type ThreadNotification =
  | {
      method: 'thread.state'
      params: { documentId: string; threadId: string; state: ThreadState; reason?: string }
    }
  | {
      method: 'run.started'
      params: {
        documentId: string
        threadId: string
        runId: string
        cli: CLIName
        model: string
        trigger: RunTrigger
        startedBy: string
        /** The page that asked for the run, which streams it to the other machines (03 §4.3). */
        peer: string
      }
    }
  | {
      method: 'thread.lockLost'
      params: {
        documentId: string
        threadId: string
        runId?: string
        /** Who holds the lock now, or null when this machine's app went away for too long. */
        by: { peer: string; user: string } | null
      }
    }
  | {
      method: 'run.ended'
      params: {
        documentId: string
        threadId: string
        runId: string
        result: 'success' | 'error' | 'interrupted' | 'maxTurns'
        durationMs: number
        error?: string
      }
    }
  | {
      method: 'message.delta'
      params: {
        documentId: string
        threadId: string
        runId: string
        messageId: string
        kind: 'text' | 'thinking'
        text: string
      }
    }
  | {
      method: 'message.completed'
      params: { documentId: string; threadId: string; runId: string; line: TranscriptLine }
    }
  | {
      method: 'tool.called'
      params: {
        documentId: string
        threadId: string
        runId: string
        callId: string
        name: string
        input: unknown
        nodeIds: string[]
      }
    }
  | {
      method: 'tool.result'
      params: {
        documentId: string
        threadId: string
        runId: string
        callId: string
        ok: boolean
        summary: string
      }
    }
  | {
      method: 'rateLimit'
      params: {
        cli: CLIName
        /** `5h`, `7d`, or `7d:<model family>`. */
        window: string
        status: 'allowed' | 'allowed_warning' | 'rejected'
        utilization?: number
        resetsAt?: string
      }
    }
  | {
      method: 'context.usage'
      params: {
        documentId: string
        threadId: string
        runId: string
        used: number
        window: number
        costUsd: number
      }
    }
  | {
      method: 'permission.request'
      params: {
        documentId: string
        threadId: string
        runId: string
        requestId: string
        toolName: string
        input: Record<string, unknown>
        /** When it is denied on its own, as an ISO time. */
        deadline: string
      }
    }
  | {
      method: 'permission.resolved'
      params: {
        documentId: string
        threadId: string
        runId: string
        requestId: string
        behavior: 'allow' | 'deny'
        by: 'person' | 'timeout' | 'interrupted'
        remember?: 'once' | 'thread'
      }
    }
  | {
      method: 'awaiting.changed'
      params: {
        documentId: string
        threadId: string
        runId: string
        waiting: boolean
        kind?: 'permission' | 'question'
      }
    }
