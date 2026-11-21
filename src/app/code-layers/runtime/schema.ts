/**
 * The messages between the app and a code layer's frame (fork, docs/03 §7), over the port the
 * app hands the frame once it loads. Each side parses what it receives: the frame runs code
 * anyone could have written.
 */
import * as v from 'valibot'

/** The message that hands the frame its port; nothing else arrives on the window. */
export const CODE_LAYER_CONNECT = 'openfigma-code-layer-connect'

const paramValueSchema = v.union([v.number(), v.boolean(), v.string()])
const sizeSchema = v.object({ width: v.number(), height: v.number() })

/** What the app sends the frame. */
export const codeLayerHostMessageSchema = v.variant('type', [
  v.object({
    type: v.literal('init'),
    params: v.record(v.string(), paramValueSchema),
    size: sizeSchema,
    reducedMotion: v.boolean()
  }),
  v.object({ type: v.literal('setParams'), patch: v.record(v.string(), paramValueSchema) }),
  v.object({ type: v.literal('resize'), size: sizeSchema }),
  v.object({
    type: v.literal('play'),
    speed: v.number(),
    loop: v.boolean(),
    delayMs: v.number()
  }),
  v.object({ type: v.literal('pause') }),
  v.object({ type: v.literal('seek'), atMs: v.number() }),
  v.object({ type: v.literal('capture'), atMs: v.number(), scale: v.number() }),
  v.object({ type: v.literal('dispose') })
])

export type CodeLayerHostMessage = v.InferOutput<typeof codeLayerHostMessageSchema>

/** What the frame sends the app. */
export const codeLayerFrameMessageSchema = v.variant('type', [
  v.object({ type: v.literal('ready') }),
  v.object({ type: v.literal('error'), message: v.string(), stack: v.optional(v.string()) }),
  v.object({
    type: v.literal('log'),
    level: v.picklist(['log', 'warn', 'error']),
    args: v.array(v.string())
  }),
  /** A still of the frame, as a PNG data URL, or why there is none. */
  v.object({
    type: v.literal('captured'),
    data: v.optional(v.string()),
    method: v.optional(v.picklist(['iframe-svg', 'canvas'])),
    error: v.optional(v.string())
  })
])

export type CodeLayerFrameMessage = v.InferOutput<typeof codeLayerFrameMessageSchema>
