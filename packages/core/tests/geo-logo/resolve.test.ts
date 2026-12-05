import { describe, expect, test } from 'bun:test'

import { differences, geoFixtureNames, readGeoFixture } from '#core-tests/helpers/geo-logo/fixtures'
import * as v from 'valibot'

import { geoConstructionBodySchema } from '@open-pencil/scene-graph/geo-logo'

import { resolve } from '#core/geo-logo/resolve'

const fixtureSchema = v.object({
  input: geoConstructionBodySchema,
  expected: v.object({
    guides: v.record(v.string(), v.unknown()),
    points: v.record(v.string(), v.unknown()),
    shapes: v.array(v.unknown()),
    problems: v.array(v.string())
  })
})

describe('resolving a construction as the prototype did (docs/07 §14, 8-1)', () => {
  for (const name of geoFixtureNames('construct')) {
    test(`${name} resolves to the same guides, points, and outlines`, () => {
      const { input, expected } = readGeoFixture(fixtureSchema, 'construct', name)
      const resolved = resolve(input)
      expect(differences(resolved.guides, expected.guides)).toEqual([])
      expect(Object.keys(resolved.guides).toSorted()).toEqual(
        Object.keys(expected.guides).toSorted()
      )
      expect(differences(resolved.points, expected.points)).toEqual([])
      expect(differences(resolved.shapes, expected.shapes)).toEqual([])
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
