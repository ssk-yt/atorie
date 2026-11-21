import * as v from 'valibot'

/*
 * A code layer (fork, docs/04 §1.6): a frame whose picture is code that runs in a sandbox, with
 * the values its author exposed. The frame's image fill is the poster, a still of the code, so
 * every format and renderer that reads images shows it, Figma included.
 */

/** A parameter's name: also its CSS variable, `--p-<name>`, and its key in `params`. */
export const paramNameSchema = v.pipe(v.string(), v.regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/))

const labelSchema = v.optional(v.pipe(v.string(), v.maxLength(80)))
const finiteSchema = v.pipe(v.number(), v.finite())

const numberSpecSchema = v.object({
  type: v.literal('number'),
  minimum: v.optional(finiteSchema),
  maximum: v.optional(finiteSchema),
  multipleOf: v.optional(v.pipe(finiteSchema, v.gtValue(0))),
  default: finiteSchema,
  'x-ui': v.optional(
    v.object({
      label: labelSchema,
      unit: v.optional(v.picklist(['ms', 's', 'px', '%', 'deg', ''])),
      control: v.optional(v.picklist(['slider', 'input']))
    })
  )
})

const integerSpecSchema = v.object({
  type: v.literal('integer'),
  minimum: v.optional(v.pipe(v.number(), v.integer())),
  maximum: v.optional(v.pipe(v.number(), v.integer())),
  default: v.pipe(v.number(), v.integer()),
  'x-ui': v.optional(v.object({ label: labelSchema }))
})

const booleanSpecSchema = v.object({
  type: v.literal('boolean'),
  default: v.boolean(),
  'x-ui': v.optional(v.object({ label: labelSchema }))
})

const enumSpecSchema = v.object({
  type: v.literal('string'),
  enum: v.pipe(v.array(v.pipe(v.string(), v.maxLength(80))), v.minLength(1), v.maxLength(24)),
  default: v.string(),
  'x-ui': v.optional(
    v.object({ label: labelSchema, labels: v.optional(v.record(v.string(), v.string())) })
  )
})

const colorSpecSchema = v.object({
  type: v.literal('string'),
  format: v.literal('color'),
  default: v.pipe(v.string(), v.maxLength(64)),
  'x-ui': v.optional(v.object({ label: labelSchema, alpha: v.optional(v.boolean()) }))
})

const easingSpecSchema = v.object({
  type: v.literal('string'),
  format: v.literal('easing'),
  default: v.pipe(v.string(), v.maxLength(128)),
  'x-ui': v.optional(v.object({ label: labelSchema }))
})

const textSpecSchema = v.object({
  type: v.literal('string'),
  default: v.string(),
  maxLength: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  'x-ui': v.optional(v.object({ label: labelSchema, multiline: v.optional(v.boolean()) }))
})

/**
 * One parameter: JSON Schema's words with a UI hint (`x-ui`). Strings tell their kinds apart by
 * `enum` and `format`, so those come before plain text, which would take them all.
 */
export const paramSpecSchema = v.union([
  numberSpecSchema,
  integerSpecSchema,
  booleanSpecSchema,
  enumSpecSchema,
  colorSpecSchema,
  easingSpecSchema,
  textSpecSchema
])

export const paramsSchemaSchema = v.object({
  type: v.literal('object'),
  properties: v.pipe(
    v.record(paramNameSchema, paramSpecSchema),
    v.check((properties) => Object.keys(properties).length <= 40, 'At most 40 parameters')
  ),
  required: v.optional(v.array(v.string())),
  'x-ui': v.optional(
    v.object({
      order: v.optional(v.array(v.string())),
      groups: v.optional(
        v.array(v.object({ id: v.string(), label: v.string(), params: v.array(v.string()) }))
      )
    })
  )
})

export const paramValueSchema = v.union([finiteSchema, v.boolean(), v.string()])

/** How the editor plays a code layer, the same items for every one, whoever wrote it. */
export const codeLayerPlaybackSchema = v.object({
  speed: v.pipe(finiteSchema, v.minValue(0.1), v.maxValue(4)),
  loop: v.boolean(),
  /** Plays while the pointer is over it, even when stopped. */
  hoverPlay: v.boolean(),
  delayMs: v.pipe(finiteSchema, v.minValue(0), v.maxValue(10_000))
})

export const codeLayerPosterSchema = v.object({
  /** The image the layer's fill shows; a new one each time the poster is taken. */
  imageHash: v.pipe(v.string(), v.nonEmpty()),
  atMs: v.optional(v.pipe(finiteSchema, v.minValue(0))),
  capturedAt: v.string(),
  method: v.picklist(['iframe-svg', 'canvas', 'worker', 'external'])
})

export const codeLayerSchema = v.object({
  v: v.literal(1),
  runtime: v.picklist(['iframe', 'worker']),
  code: v.pipe(v.string(), v.maxLength(200_000)),
  paramsSchema: paramsSchemaSchema,
  params: v.record(v.string(), paramValueSchema),
  defaults: v.record(v.string(), paramValueSchema),
  poster: v.optional(codeLayerPosterSchema),
  /** Where `<script type="importmap">` may load modules from, besides the page itself. */
  importmapOrigins: v.array(v.pipe(v.string(), v.maxLength(200))),
  capabilities: v.array(v.picklist(['seek', 'capture'])),
  durationMs: v.optional(v.pipe(finiteSchema, v.minValue(0))),
  playback: v.optional(codeLayerPlaybackSchema, {
    speed: 1,
    loop: true,
    hoverPlay: false,
    delayMs: 0
  }),
  generatedBy: v.optional(v.object({ thread: v.string(), run: v.optional(v.string()) })),
  createdAt: v.string(),
  updatedAt: v.string()
})

export type ParamSpec = v.InferOutput<typeof paramSpecSchema>
export type ParamsSchema = v.InferOutput<typeof paramsSchemaSchema>
export type ParamValue = v.InferOutput<typeof paramValueSchema>
export type CodeLayerPlayback = v.InferOutput<typeof codeLayerPlaybackSchema>
export type CodeLayerPoster = v.InferOutput<typeof codeLayerPosterSchema>
export type CodeLayer = v.InferOutput<typeof codeLayerSchema>
