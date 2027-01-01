import * as v from 'valibot'

const coordinateSchema = v.pipe(v.number(), v.finite())

/**
 * Where a thread's window stands: its offset from its layer, its comment's pin, or the canvas's
 * origin. One standing on its own in an isle says which, and where that isle stood then, so the
 * window goes where the isle goes; null is a window that was put in none. Left out, as by an older
 * app, it is not known.
 */
export const windowPlaceSchema = v.object({
  dx: coordinateSchema,
  dy: coordinateSchema,
  isle: v.nullish(
    v.object({
      id: v.string(),
      x: coordinateSchema,
      y: coordinateSchema,
      width: coordinateSchema,
      height: coordinateSchema
    })
  )
})
export type WindowPlace = v.InferOutput<typeof windowPlaceSchema>
