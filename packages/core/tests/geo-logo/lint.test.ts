import { describe, expect, test } from 'bun:test'

import { geoFixtureNames, readGeoFixture } from '#core-tests/helpers/geo-logo/fixtures'
import * as v from 'valibot'

import {
  geoConstructionBodySchema,
  type GeoConstructionBody
} from '@open-pencil/scene-graph/geo-logo'

import { lintConstruction, type LintKind } from '#core/geo-logo/lint'
import { resolve } from '#core/geo-logo/resolve'

const fixtureSchema = v.object({
  input: geoConstructionBodySchema,
  expected: v.object({ lint_text: v.string() })
})

const KINDS: Record<string, LintKind> = {
  UNRESOLVED: 'unresolved',
  KINKS: 'kink',
  'TINY EDGES': 'tiny-edge',
  'THIN PARTS': 'thin-part',
  'THIN GAPS': 'thin-gap',
  'NEAR-MISSES': 'near-miss',
  'OFF-MODULE RADII': 'off-module-radius',
  'OFF-MODULE CENTRES': 'off-module-centre',
  'FREE POINTS': 'free-point',
  'DUPLICATE POINTS': 'duplicate-point'
}

/** The kinds and counts the prototype's `lint` printed: listed, and too many to list. */
function prototypeCounts(text: string) {
  const listed: Partial<Record<LintKind, number>> = {}
  const omitted: Partial<Record<LintKind, number>> = {}
  const places: [number, number][] = []
  for (const line of text.split('\n')) {
    const section = /^([A-Z][A-Z -]+) \((\d+)\) - (.*)$/.exec(line)
    if (section) {
      const kind = KINDS[section[1]]
      if (section[3].startsWith('too many')) omitted[kind] = Number(section[2])
      else listed[kind] = Number(section[2])
    }
    const thin = /^ {2}(?:ink|gap) around ([-\d.]+),([-\d.]+):/.exec(line)
    if (thin) places.push([Number(thin[1]), Number(thin[2])])
  }
  return { listed, omitted, places }
}

function lint(doc: GeoConstructionBody) {
  const report = lintConstruction(doc, resolve(doc))
  const listed: Partial<Record<LintKind, number>> = {}
  for (const finding of report.findings) listed[finding.kind] = (listed[finding.kind] ?? 0) + 1
  return { report, listed }
}

/*
 * The thin-part check also reports a narrow neck however short, which the prototype left out by
 * size: these are the ones it adds to the fixtures, each looked at and real (an ink bridge between
 * a white arc and a white triangle's tip; a short narrow stretch of a gap).
 */
const NECKS: Record<string, { kind: LintKind; at: [number, number] }[]> = {
  'compass-draw.json': [{ kind: 'thin-part', at: [768, 416] }],
  'traced-gorilla.json': [{ kind: 'thin-gap', at: [707, 791] }]
}

describe('geo_lint against the prototype (docs/03 §1.6)', () => {
  for (const name of geoFixtureNames('construct')) {
    test(`${name}: the same kinds of finding, as many`, () => {
      const fixture = readGeoFixture(fixtureSchema, 'construct', name)
      const expected = prototypeCounts(fixture.expected.lint_text)
      const { report, listed } = lint(fixture.input)
      const necks = NECKS[name] ?? []
      for (const neck of necks) expected.listed[neck.kind] = (expected.listed[neck.kind] ?? 0) + 1
      expect(listed).toEqual(expected.listed)
      // The prototype printed nothing for too many centres or free points; here they are counted.
      expect(report.omitted).toMatchObject(expected.omitted)
      expect(report.summary.findings).toBe(report.findings.length)
      for (const finding of report.findings) expect(finding.at).not.toBeNull()

      const thin = report.findings.filter((f) => f.kind === 'thin-part' || f.kind === 'thin-gap')
      const places = [...expected.places, ...necks.map((neck) => neck.at)]
      expect(thin).toHaveLength(places.length)
      for (const [x, y] of places) {
        const near = thin.some((f) => f.at && Math.hypot(f.at[0] - x, f.at[1] - y) < 3)
        expect(near).toBe(true)
      }
    })
  }

  test('a thin gap near an acknowledged place is not counted again', () => {
    const fixture = readGeoFixture(fixtureSchema, 'construct', 'traced-gorilla.json')
    const before = lint(fixture.input).report
    const gap = before.findings.find((f) => f.kind === 'thin-gap')
    if (!gap?.at) throw new Error('no thin gap to acknowledge')
    const after = lint({
      ...fixture.input,
      acks: [{ at: gap.at, note: 'tapers on purpose' }]
    })
    expect(after.listed['thin-gap']).toBe(
      before.findings.filter((f) => f.kind === 'thin-gap').length - 1
    )
    expect(after.report.notes).toContain('1 thin part(s)/gap(s) acknowledged as intentional')
  })

  test('two guides that never meet are placed where the point was asked to be', () => {
    const doc: GeoConstructionBody = {
      unit: 10,
      guides: {
        a: { type: 'circle', c: [0, 0], r: 10 },
        b: { type: 'circle', c: [0, 0], r: 20 }
      },
      points: { p: { a: 'a', b: 'b', near: [25, 3] }, q: { at: [0, 30] } },
      shapes: [
        {
          id: 's',
          op: 'add',
          path: [
            ['p', null, null],
            ['q', null, null],
            ['p', 'a', 'cw']
          ]
        }
      ]
    }
    const { report } = lint(doc)
    const unresolved = report.findings.filter((f) => f.kind === 'unresolved')
    expect(unresolved.length).toBeGreaterThan(0)
    expect(unresolved[0].at).toEqual([25, 3])
    expect(report.advice.unresolved).toContain('fix these first')
  })

  test('with no shapes there is nothing else to review', () => {
    const { report } = lint({ unit: 1, guides: {}, points: {}, shapes: [] })
    expect(report.findings).toEqual([])
    expect(report.notes).toEqual(['no shapes yet: nothing else to review'])
  })
})
