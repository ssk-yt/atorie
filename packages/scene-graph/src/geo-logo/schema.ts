import * as v from 'valibot'

/*
 * A geometric logo's construction (fork, docs/04 §1.9): the guides, points, and outlines a mark of
 * circular arcs and straight lines is built from. It is kept on the logo's frame and is the source
 * the `geo_` tools read and write; the mark and guides on the canvas are drawn from it.
 */

/** The most guides, points, or shapes a construction holds; a traced animal has a few hundred. */
const MAX_ITEMS = 5000
const MAX_PATH = 5000

/** An ID a command names: letters, digits, and underscores, as the prototype's `lg` takes. */
export const geoIdSchema = v.pipe(v.string(), v.regex(/^[\p{L}\p{N}_]{1,64}$/u))

const finiteSchema = v.pipe(v.number(), v.finite())
export const geoPositionSchema = v.tuple([finiteSchema, finiteSchema])

const circleSchema = v.strictObject({
  type: v.literal('circle'),
  c: geoPositionSchema,
  r: v.pipe(finiteSchema, v.gtValue(0))
})

const lineSchema = v.strictObject({
  type: v.literal('line'),
  p: geoPositionSchema,
  q: geoPositionSchema
})

const offsetSchema = v.strictObject({ type: v.literal('offset'), g: geoIdSchema, d: finiteSchema })

const filletSchema = v.strictObject({
  type: v.literal('fillet'),
  g1: geoIdSchema,
  g2: geoIdSchema,
  r: v.pipe(finiteSchema, v.gtValue(0)),
  near: v.optional(geoPositionSchema)
})

const tangentSchema = v.strictObject({
  type: v.literal('tangent'),
  g1: geoIdSchema,
  g2: geoIdSchema,
  near: v.optional(geoPositionSchema)
})

export const geoTransformSchema = v.variant('kind', [
  v.strictObject({ kind: v.literal('mirror'), about: geoIdSchema }),
  v.strictObject({
    kind: v.literal('rotate'),
    deg: finiteSchema,
    about: v.optional(geoIdSchema),
    c: v.optional(geoPositionSchema)
  }),
  v.strictObject({ kind: v.literal('translate'), d: geoPositionSchema })
])

/** A guide of a copy: its original moved by the copy's transform, as copies expand to. */
const transformedSchema = v.strictObject({
  type: v.literal('xf'),
  src: geoIdSchema,
  xf: geoTransformSchema
})

export const geoGuideSchema = v.variant('type', [
  circleSchema,
  lineSchema,
  offsetSchema,
  filletSchema,
  tangentSchema,
  transformedSchema
])

export const geoPointSchema = v.union([
  v.strictObject({ at: geoPositionSchema }),
  v.strictObject({ a: geoIdSchema, b: geoIdSchema, near: v.optional(geoPositionSchema) }),
  v.strictObject({ on: geoIdSchema, near: geoPositionSchema }),
  v.strictObject({ src: geoIdSchema, xf: geoTransformSchema })
])

const opSchema = v.picklist(['add', 'cut'])
const directionSchema = v.nullable(v.picklist(['cw', 'ccw']))

/** One edge: from the point along the guide (or straight, when null) to the next entry's point. */
export const geoPathEntrySchema = v.tuple([geoIdSchema, v.nullable(geoIdSchema), directionSchema])

export const geoShapeSchema = v.union([
  v.strictObject({
    id: geoIdSchema,
    op: opSchema,
    path: v.pipe(v.array(geoPathEntrySchema), v.minLength(2), v.maxLength(MAX_PATH))
  }),
  v.strictObject({ id: geoIdSchema, op: opSchema, circle: geoIdSchema }),
  v.strictObject({
    id: geoIdSchema,
    op: opSchema,
    copy: v.strictObject({
      of: geoIdSchema,
      xf: geoTransformSchema,
      suffix: v.pipe(v.string(), v.regex(/^[\p{L}\p{N}_]{1,32}$/u)),
      flip: v.boolean()
    })
  })
])

export const geoAckSchema = v.strictObject({
  at: geoPositionSchema,
  note: v.pipe(v.string(), v.maxLength(200))
})

const boundedRecord = <T extends v.GenericSchema>(item: T) =>
  v.pipe(
    v.record(geoIdSchema, item),
    v.check((record) => Object.keys(record).length <= MAX_ITEMS, `At most ${MAX_ITEMS} entries`)
  )

/** What a construction resolves: the parts the prototype's documents hold. */
export const geoConstructionBodySchema = v.object({
  unit: v.pipe(finiteSchema, v.gtValue(0)),
  guides: boundedRecord(geoGuideSchema),
  points: boundedRecord(geoPointSchema),
  shapes: v.pipe(v.array(geoShapeSchema), v.maxLength(MAX_ITEMS)),
  acks: v.optional(v.pipe(v.array(geoAckSchema), v.maxLength(MAX_ITEMS)))
})

/** The field: the region of construction coordinates the logo's frame shows, `[x0, y0, x1, y1]`. */
export const geoFieldSchema = v.pipe(
  v.tuple([finiteSchema, finiteSchema, finiteSchema, finiteSchema]),
  v.check(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, 'A field runs right and down from its start')
)

export const geoConstructionSchema = v.strictObject({
  version: v.literal(1),
  field: geoFieldSchema,
  ...geoConstructionBodySchema.entries
})

export type GeoConstruction = v.InferOutput<typeof geoConstructionSchema>
export type GeoConstructionBody = v.InferOutput<typeof geoConstructionBodySchema>
export type GeoGuide = v.InferOutput<typeof geoGuideSchema>
export type GeoPoint = v.InferOutput<typeof geoPointSchema>
export type GeoShape = v.InferOutput<typeof geoShapeSchema>
export type GeoPathEntry = v.InferOutput<typeof geoPathEntrySchema>
export type GeoTransform = v.InferOutput<typeof geoTransformSchema>
export type GeoPosition = v.InferOutput<typeof geoPositionSchema>
export type GeoAck = v.InferOutput<typeof geoAckSchema>
