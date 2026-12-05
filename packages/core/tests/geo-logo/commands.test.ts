import { describe, expect, test } from 'bun:test'

import { differences, readGeoFixture } from '#core-tests/helpers/geo-logo/fixtures'
import * as v from 'valibot'

import type { GeoConstruction } from '@open-pencil/scene-graph/geo-logo'

import { applyCommands } from '#core/geo-logo/commands'
import { queryConstruction } from '#core/geo-logo/query'
import { resolve } from '#core/geo-logo/resolve'

const EMPTY: GeoConstruction = {
  version: 1,
  field: [0, 0, 100, 100],
  unit: 1,
  guides: {},
  points: {},
  shapes: []
}

const fixtureSchema = v.object({
  script: v.string(),
  expected: v.object({
    doc: v.record(v.string(), v.unknown()),
    output: v.array(v.string()),
    problems: v.array(v.string())
  })
})

function applied(text: string, start = EMPTY) {
  const result = applyCommands(start, text)
  if (!result.ok) throw new Error(`line ${result.line}: ${result.error}`)
  return result
}

describe('geo_apply commands, as the prototype’s lg batch runs them (docs/03 §1.6)', () => {
  test('every command makes the document and prints the lines the prototype did', () => {
    const { script, expected } = readGeoFixture(fixtureSchema, 'commands', 'every-command.json')
    const result = applied(script)
    const { version: _version, field: _field, ...doc } = result.construction
    expect(differences(doc, expected.doc, 1e-9)).toEqual([])
    expect(Object.keys(doc.guides).toSorted()).toEqual(
      Object.keys(expected.doc.guides ?? {}).toSorted()
    )
    // The fillet's solutions are listed in another order: Python lists a set's.
    const fillet = (line: string) => line.replace(/centres: .*/, 'centres: …')
    expect(result.results.map((line) => fillet(line.text))).toEqual(expected.output.map(fillet))
    expect(resolve(result.construction).problems).toEqual(expected.problems)
  })

  test('a failing line changes nothing and is named with why', () => {
    const start = applied('circle O 50,50 30').construction
    const result = applyCommands(
      start,
      'circle A 10,10 5\n\n# a comment\npoint P O nowhere --near 1,1'
    )
    expect(result).toEqual({
      ok: false,
      error: 'no guide named nowhere',
      line: 4,
      command: 'point P O nowhere --near 1,1'
    })
    expect(Object.keys(start.guides)).toEqual(['O'])
  })

  test('negative coordinates are positions, not options', () => {
    const { construction } = applied('line d 10,90 -20,-30\npoint p -5,-2.5')
    expect(construction.guides.d).toEqual({ type: 'line', p: [10, 90], q: [-20, -30] })
    expect(construction.points.p).toEqual({ at: [-5, -2.5] })
  })

  test('a construction that resolves no further keeps its problems but applies', () => {
    const result = applied('circle a 0,0 5\ncircle b 20,0 5\npoint x a b --near 10,0')
    expect(resolve(result.construction).problems).toEqual([
      'point x: a and b do not touch (gap 10); using the closest-approach point'
    ])
  })

  test('geo_query answers without changing anything', () => {
    const { construction } = applied('circle O 50,50 30\nline ax 50,0 50,100\nline h 0,90 100,90')
    const answered = queryConstruction(
      construction,
      'intersections O ax\nfillets O h 5\ntangents O O'
    )
    if (!answered.ok) throw new Error(answered.error)
    expect(answered.results[0].text).toBe('50,20  50,80')
    // Only the circle 5 outside O touches the line 5 above it.
    expect(answered.results[1].text).toBe('1 solutions, centres: 50,85')
    expect(answered.results[2].text).toBe('they have no common tangent')
    expect(queryConstruction(construction, 'circle Q 0,0 1')).toMatchObject({
      ok: false,
      error: expect.stringContaining('use geo_apply')
    })
  })
})
