import { describe, expect, test } from 'bun:test'

import { differences, geoFixtureNames, readGeoFixture } from '#core-tests/helpers/geo-logo/fixtures'
import { omit } from 'es-toolkit'
import * as v from 'valibot'

import { geoConstructionBodySchema } from '@open-pencil/scene-graph/geo-logo'

import { resolve } from '#core/geo-logo/resolve'

const positionSchema = v.tuple([v.number(), v.number()])
const guideSchema = v.union([
  v.looseObject({ type: v.literal('circle'), c: positionSchema, r: v.number() }),
  v.looseObject({ type: v.literal('line'), p: positionSchema, q: positionSchema })
])
const primSchema = v.looseObject({ a: positionSchema, b: positionSchema })

const fixtureSchema = v.object({
  input: geoConstructionBodySchema,
  expected: v.object({
    guides: v.record(v.string(), guideSchema),
    points: v.record(v.string(), positionSchema),
    shapes: v.array(v.looseObject({ prims: v.array(primSchema) })),
    problems: v.array(v.string())
  })
})

type Fixture = v.InferOutput<typeof fixtureSchema>
type Position = [number, number]

const EXACT = 1e-6
/*
 * Where two guides only touch, the meeting point moves by about the square root of the rounding
 * error, so another machine's maths library puts it a few millionths away (traced-gorilla's p14,
 * where two circles meet at 1e-13 degrees). Those points, and the edges ending at them, are held
 * to this instead.
 */
const TOUCHING = 1e-4

/** The points two guides meet at where they only touch, by their expected position. */
function touchingPoints({ input, expected }: Fixture): Position[] {
  const along = (id: string, at: Position): Position | null => {
    const g = Object.hasOwn(expected.guides, id) ? expected.guides[id] : undefined
    if (!g) return null
    if (g.type === 'line') return [g.q[0] - g.p[0], g.q[1] - g.p[1]]
    return [g.c[1] - at[1], at[0] - g.c[0]]
  }
  const out: Position[] = []
  for (const [id, raw] of Object.entries(input.points)) {
    const at = Object.hasOwn(expected.points, id) ? expected.points[id] : undefined
    if (!at || !('a' in raw)) continue
    const u = along(raw.a, at)
    const w = along(raw.b, at)
    if (!u || !w) continue
    const sin =
      Math.abs(u[0] * w[1] - u[1] * w[0]) / (Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]))
    if (sin < 1e-6) out.push(at)
  }
  return out
}

const near = (p: Position, points: readonly Position[]) =>
  points.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-3)

describe('resolving a construction as the prototype did (docs/07 §14, 8-1)', () => {
  for (const name of geoFixtureNames('construct')) {
    test(`${name} resolves to the same guides, points, and outlines`, () => {
      const { input, expected } = readGeoFixture(fixtureSchema, 'construct', name)
      const resolved = resolve(input)
      expect(differences(resolved.guides, expected.guides)).toEqual([])
      expect(Object.keys(resolved.guides).toSorted()).toEqual(
        Object.keys(expected.guides).toSorted()
      )
      const touching = touchingPoints({ input, expected })
      const pointDifferences = Object.entries(expected.points).flatMap(([id, at]) =>
        differences(
          Reflect.get(resolved.points, id),
          at,
          near(at, touching) ? TOUCHING : EXACT,
          `.${id}`
        )
      )
      expect(pointDifferences).toEqual([])
      expect(resolved.shapes).toHaveLength(expected.shapes.length)
      const shapeDifferences = expected.shapes.flatMap((shape, i) => [
        ...differences(
          omit(resolved.shapes[i], ['prims']),
          omit(shape, ['prims']),
          EXACT,
          `[${i}]`
        ),
        ...shape.prims.flatMap((prim, j) =>
          differences(
            resolved.shapes[i].prims[j],
            prim,
            near(prim.a, touching) || near(prim.b, touching) ? TOUCHING : EXACT,
            `[${i}].prims[${j}]`
          )
        )
      ])
      expect(shapeDifferences).toEqual([])
      expect(resolved.problems).toEqual(expected.problems)
    })
  }

  test('derived guides follow an edit of what they are built on', () => {
    const { input } = readGeoFixture(fixtureSchema, 'construct', 'aria-c1.json')
    const before = resolve(input).guides.bi
    const bigger = structuredClone(input)
    const bo = bigger.guides.bo
    if (bo.type !== 'circle') throw new Error('bo is a circle in the fixture')
    bo.r += 2
    const after = resolve(bigger).guides.bi
    expect(before.type === 'circle' && after.type === 'circle' && after.r - before.r).toBe(2)
  })

  test('what does not resolve is named, not thrown', () => {
    const resolved = resolve({
      unit: 1,
      guides: {
        a: { type: 'line', p: [0, 0], q: [1, 0] },
        b: { type: 'line', p: [0, 5], q: [1, 5] },
        o: { type: 'offset', g: 'gone', d: 2 }
      },
      points: { x: { a: 'a', b: 'b' } },
      shapes: [
        {
          id: 's',
          op: 'add',
          path: [
            ['x', 'a', null],
            ['y', null, null]
          ]
        }
      ]
    })
    expect(resolved.problems).toEqual([
      'guide o: gone is unresolved',
      'point x: a and b never meet (parallel or concentric)',
      'shape s: edge x->y refers to something unresolved'
    ])
    expect(resolved.shapes).toEqual([])
  })
})
