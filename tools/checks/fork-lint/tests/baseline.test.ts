import { describe, expect, test } from 'bun:test'

import { compareWithBaseline, countFindings } from '../src/baseline'

const finding = (filename: string, code: string) => ({ filename, code, message: '' })

describe('fork lint baseline', () => {
  test('passes findings the baseline allows', () => {
    const found = countFindings([finding('a.vue', 'rule-a'), finding('a.vue', 'rule-a')])
    expect(compareWithBaseline(found, { 'a.vue': { 'rule-a': 2 } })).toEqual({
      exceeded: [],
      shrunk: []
    })
  })

  test('fails a new rule, a new file, or more of an allowed rule', () => {
    const found = countFindings([
      finding('a.vue', 'rule-a'),
      finding('a.vue', 'rule-a'),
      finding('a.vue', 'rule-b'),
      finding('b.ts', 'rule-a')
    ])
    const { exceeded } = compareWithBaseline(found, { 'a.vue': { 'rule-a': 1 } })
    expect(exceeded).toEqual([
      { file: 'a.vue', rule: 'rule-a', allowed: 1, found: 2 },
      { file: 'a.vue', rule: 'rule-b', allowed: 0, found: 1 },
      { file: 'b.ts', rule: 'rule-a', allowed: 0, found: 1 }
    ])
  })

  test('reports findings fixed since the baseline was written', () => {
    const { shrunk, exceeded } = compareWithBaseline({}, { 'a.vue': { 'rule-a': 3 } })
    expect(exceeded).toEqual([])
    expect(shrunk).toEqual([{ file: 'a.vue', rule: 'rule-a', allowed: 3, found: 0 }])
  })
})
