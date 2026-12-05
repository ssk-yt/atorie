import { readdirSync, readFileSync } from 'node:fs'

import { corePackagePath } from '#core-tests/helpers/paths'
import * as v from 'valibot'

/** The geometric logo fixtures the prototype made (`tests/fixtures/geo-logo/README.md`). */
export function geoFixturePath(...segments: string[]): string {
  return corePackagePath('tests', 'fixtures', 'geo-logo', ...segments)
}

export function readGeoFixture<T extends v.GenericSchema>(schema: T, ...segments: string[]) {
  const text = readFileSync(geoFixturePath(...segments), 'utf8')
  return v.parse(v.pipe(v.string(), v.parseJson(), schema), text)
}

export function geoFixtureNames(folder: string): string[] {
  return readdirSync(geoFixturePath(folder))
    .filter((name) => name.endsWith('.json'))
    .toSorted()
}

/**
 * Where `actual` differs from `expected` in the keys `expected` has, numbers within `tolerance`;
 * a missing value matches an expected null, as the prototype writes `None`.
 */
export function differences(
  actual: unknown,
  expected: unknown,
  tolerance = 1e-6,
  path = ''
): string[] {
  if (typeof expected === 'number')
    return typeof actual === 'number' && Math.abs(actual - expected) <= tolerance
      ? []
      : [`${path}: ${String(actual)} != ${expected}`]
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length)
      return [`${path}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`]
    return expected.flatMap((item, i) => differences(actual[i], item, tolerance, `${path}[${i}]`))
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object') return [`${path}: missing`]
    return Object.entries(expected).flatMap(([key, item]) =>
      differences(Reflect.get(actual, key), item, tolerance, `${path}.${key}`)
    )
  }
  if (expected === null && actual === undefined) return []
  return actual === expected
    ? []
    : [`${path}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`]
}
