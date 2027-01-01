import * as v from 'valibot'

import { layoutLength, layoutPosition } from '#core/tools/schema'

const islandSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.description('An island: its ID, its key, or its name, one made earlier in this call included')
)
const layerIdsSchema = v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(500))
const nameSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(200))
const keySchema = v.pipe(
  v.string(),
  v.regex(/^[1-9]\d{0,2}$/),
  v.description(
    'The number that jumps to it, from 1; an island that has it takes this one’s in exchange'
  )
)
const placingSchema = v.optional(
  v.pipe(
    v.picklist(['keep', 'pack']),
    v.description(
      'keep (default) leaves the layers where they are on the canvas; pack lays them out in rows, ' +
        'the first one leading, for layers scattered over the page'
    )
  )
)

/** What `edit_islands` does to a page's isles, one step at a time. */
export const islandOperationSchema = v.variant('op', [
  v.strictObject({
    op: v.literal('create'),
    name: nameSchema,
    layer_ids: v.optional(layerIdsSchema),
    layout: placingSchema,
    key: v.optional(keySchema)
  }),
  v.strictObject({
    op: v.literal('add'),
    island: islandSchema,
    layer_ids: layerIdsSchema,
    layout: placingSchema
  }),
  v.strictObject({ op: v.literal('take_out'), layer_ids: layerIdsSchema }),
  v.strictObject({ op: v.literal('rename'), island: islandSchema, name: nameSchema }),
  v.strictObject({ op: v.literal('set_key'), island: islandSchema, key: keySchema }),
  v.strictObject({ op: v.literal('fit'), island: islandSchema }),
  v.strictObject({
    op: v.literal('resize'),
    island: islandSchema,
    width: layoutLength('Width in pixels', 1),
    height: layoutLength('Height in pixels', 1)
  }),
  v.strictObject({
    op: v.literal('move'),
    island: islandSchema,
    x: layoutPosition('X on the page'),
    y: layoutPosition('Y on the page')
  }),
  v.strictObject({
    op: v.literal('link'),
    from: islandSchema,
    to: islandSchema,
    label: v.optional(v.pipe(v.string(), v.maxLength(80), v.regex(/^[^\t\n]*$/)))
  }),
  v.strictObject({ op: v.literal('unlink'), from: islandSchema, to: islandSchema }),
  v.strictObject({
    op: v.literal('arrange'),
    layout: v.pipe(
      v.picklist(['tree', 'row', 'grid']),
      v.description('tree puts each island under the one linked to it')
    )
  }),
  v.strictObject({
    op: v.literal('remove'),
    island: islandSchema,
    delete_layers: v.optional(
      v.pipe(v.boolean(), v.description('Delete its layers too; by default they stay on the page'))
    )
  })
])

export type IslandOperation = v.InferOutput<typeof islandOperationSchema>
