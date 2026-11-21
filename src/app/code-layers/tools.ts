import { fromUint8Array } from 'js-base64'
import * as v from 'valibot'

import {
  DEFAULT_IMPORT_ORIGINS,
  defaultParams,
  fitParams,
  paramsSchemaSchema,
  patchParams,
  readCodeLayer,
  type CodeLayer,
  type ParamsSchema
} from '@open-pencil/scene-graph/code-layers'
import { computeImageHash } from '@open-pencil/scene-graph/images'

import type { EditorStore } from '@/app/editor/active-store'

import { checkCodeLayer, type CodeLayerCheck } from './check'
import type { CodeLayerLog } from './runtime/frame'

/*
 * The app's part of the code layer tools (fork, docs/03 §1.3). Before a create or update is kept
 * it runs the code, refuses code that breaks the runtime contract, and takes the poster, which
 * the Core tool then writes in the same edit. capture_code_layer it answers itself.
 */

/** Tools the app runs the code for before Core keeps the change. */
export const CODE_LAYER_CHECKED_TOOLS: ReadonlySet<string> = new Set([
  'create_code_layer',
  'update_code_layer',
  'set_code_layer_params'
])

/** Tools only the app can answer. */
export const CODE_LAYER_APP_TOOLS: ReadonlySet<string> = new Set(['capture_code_layer'])

const valueSchema = v.union([v.number(), v.boolean(), v.string()])
const callSchema = v.object({
  id: v.optional(v.string()),
  code: v.optional(v.string()),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
  params_schema: v.optional(v.unknown()),
  params: v.optional(v.record(v.string(), valueSchema)),
  /** set_code_layer_params' values, which change the picture as an update's do. */
  patch: v.optional(v.record(v.string(), valueSchema)),
  import_origins: v.optional(v.array(v.string()))
})

type CallArgs = v.InferOutput<typeof callSchema>
type Proposal = {
  layer: Pick<CodeLayer, 'code' | 'importmapOrigins' | 'params'>
  size: { width: number; height: number }
}

/** The schema a call leaves the layer with, or null when Core will refuse it with its reason. */
function schemaOf(args: CallArgs, existing: CodeLayer | undefined): ParamsSchema | null {
  if (!args.params_schema) return existing?.paramsSchema ?? null
  const parsed = v.safeParse(paramsSchemaSchema, args.params_schema)
  return parsed.success ? parsed.output : null
}

function originsOf(args: CallArgs, existing: CodeLayer | undefined): string[] {
  if (!args.import_origins) return existing?.importmapOrigins ?? DEFAULT_IMPORT_ORIGINS
  return args.import_origins.flatMap((origin) =>
    URL.canParse(origin) ? [new URL(origin).origin] : []
  )
}

/** The layer a create or update would keep, as far as running its code needs. */
function proposed(store: EditorStore, creating: boolean, args: CallArgs): Proposal | null {
  const current = args.id ? store.graph.getNode(args.id) : undefined
  const existing = current && readCodeLayer(current)
  if (!creating && !existing) return null
  const schema = schemaOf(args, existing)
  if (!schema) return null
  const start = existing ? fitParams(schema, existing.params) : defaultParams(schema)
  const patched = patchParams(schema, start, args.params ?? {})
  const code = args.code ?? existing?.code
  if (!patched.ok || !code) return null
  const size = current
    ? { width: current.width, height: current.height }
    : { width: args.width ?? 0, height: args.height ?? 0 }
  if (size.width <= 0 || size.height <= 0) return null
  return {
    layer: { code, importmapOrigins: originsOf(args, existing), params: patched.params },
    size
  }
}

/** What a frame's console said, for the agent: errors and warnings first, a few lines each. */
function consoleOf(logs: CodeLayerLog[]): string[] | undefined {
  if (logs.length === 0) return undefined
  return logs.slice(-10).map((log) => `${log.level}: ${log.text.slice(0, 500)}`)
}

export type CheckedCall =
  | { proceed: true; args: Record<string, unknown>; notes: Record<string, unknown> }
  | { proceed: false; result: unknown }

/**
 * Runs the code a create or update would keep. Code that is not ready in time, or throws first,
 * is refused with `runtime_contract`; otherwise the poster joins the call's arguments for Core.
 * An update that changes neither code nor values keeps its poster.
 */
export async function checkCodeLayerCall(
  store: EditorStore,
  toolName: string,
  args: Record<string, unknown>,
  thread: string | undefined
): Promise<CheckedCall> {
  const parsed = v.safeParse(callSchema, args)
  if (!parsed.success) return { proceed: true, args, notes: {} }
  const call = {
    output: parsed.output.patch ? { ...parsed.output, params: parsed.output.patch } : parsed.output
  }
  const changesPicture =
    toolName === 'create_code_layer' ||
    call.output.code !== undefined ||
    call.output.params !== undefined ||
    call.output.params_schema !== undefined
  const target = changesPicture
    ? proposed(store, toolName === 'create_code_layer', call.output)
    : null
  if (!target) return { proceed: true, args, notes: {} }
  const check: CodeLayerCheck = await checkCodeLayer(target.layer, target.size)
  if (!check.ok) {
    return {
      proceed: false,
      result: { error: 'runtime_contract', detail: check.detail, console: consoleOf(check.logs) }
    }
  }
  const notes: Record<string, unknown> = {}
  const log = consoleOf(check.logs)
  if (log) notes.console = log
  const host: Record<string, unknown> = thread ? { thread } : {}
  if (check.still.ok) {
    const hash = computeImageHash(check.still.bytes)
    store.graph.images.set(hash, check.still.bytes)
    Object.assign(host, { poster_image: hash, poster_at_ms: 0, poster_method: check.still.method })
  } else {
    // The layer is kept; it shows its stage until a still can be taken here.
    notes.poster = `No poster: ${check.still.error}`
  }
  return { proceed: true, args: { ...args, host }, notes }
}

const captureSchema = v.object({ id: v.string(), at_ms: v.optional(v.number()) })

/** capture_code_layer: the layer at a moment, as an image the agent can look at. */
export async function answerCodeLayerTool(
  store: EditorStore,
  toolName: string,
  args: Record<string, unknown>
): Promise<unknown> {
  if (toolName !== 'capture_code_layer') return { error: `Unknown tool: ${toolName}` }
  const parsed = v.safeParse(captureSchema, args)
  if (!parsed.success) return { error: v.summarize(parsed.issues) }
  const node = store.graph.getNode(parsed.output.id)
  const layer = node && readCodeLayer(node)
  if (!node || !layer) return { error: `Node "${parsed.output.id}" is not a code layer` }
  const size = { width: node.width, height: node.height }
  const check = await checkCodeLayer(layer, size, parsed.output.at_ms ?? 0)
  if (!check.ok)
    return { error: 'runtime_contract', detail: check.detail, console: consoleOf(check.logs) }
  if (!check.still.ok)
    return { error: `No still: ${check.still.error}`, console: consoleOf(check.logs) }
  return {
    mimeType: 'image/png',
    base64: fromUint8Array(check.still.bytes),
    byteLength: check.still.bytes.length,
    width: size.width * 2,
    height: size.height * 2,
    console: consoleOf(check.logs)
  }
}

export type PreparedCall =
  | { answered: true; result: unknown }
  | { answered: false; args: Record<string, unknown>; notes: Record<string, unknown> }

/**
 * A tool call on its way to Core, given the app's part first: a code layer tool is checked, or
 * answered here; any other call passes as it is. `thread` is the thread making the call, which
 * the layer records as its maker.
 */
export async function prepareCodeLayerCall(
  store: EditorStore,
  toolName: string,
  args: Record<string, unknown>,
  thread: string | undefined
): Promise<PreparedCall> {
  if (CODE_LAYER_APP_TOOLS.has(toolName)) {
    return { answered: true, result: await answerCodeLayerTool(store, toolName, args) }
  }
  if (!CODE_LAYER_CHECKED_TOOLS.has(toolName)) return { answered: false, args, notes: {} }
  const checked = await checkCodeLayerCall(store, toolName, args, thread)
  return checked.proceed
    ? { answered: false, args: checked.args, notes: checked.notes }
    : { answered: true, result: checked.result }
}

/** Core's answer with what the app noticed added, unless Core refused the call. */
export function withCodeLayerNotes(result: unknown, notes: Record<string, unknown>): unknown {
  if (Object.keys(notes).length === 0 || !result || typeof result !== 'object' || 'error' in result)
    return result
  return { ...result, ...notes }
}
