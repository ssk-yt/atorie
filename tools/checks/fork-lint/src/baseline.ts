import * as v from 'valibot'

/** How many findings of each rule a file may still have: the debt the fork carries, file by file. */
export const baselineSchema = v.record(
  v.string(),
  v.record(v.string(), v.pipe(v.number(), v.integer(), v.minValue(1)))
)
export type Baseline = v.InferOutput<typeof baselineSchema>

export const diagnosticsSchema = v.object({
  diagnostics: v.array(v.object({ filename: v.string(), code: v.string(), message: v.string() }))
})
export type Diagnostic = v.InferOutput<typeof diagnosticsSchema>['diagnostics'][number]

/** Findings counted by file, then by rule. */
export function countFindings(diagnostics: readonly Diagnostic[]): Baseline {
  const counts: Baseline = {}
  for (const { filename, code } of diagnostics) {
    const rules = (counts[filename] ??= {})
    rules[code] = (rules[code] ?? 0) + 1
  }
  return counts
}

export interface Comparison {
  /** File and rule pairs with more findings than the baseline allows, or none allowed. */
  exceeded: { file: string; rule: string; allowed: number; found: number }[]
  /** Pairs that now have fewer findings than the baseline allows: the baseline can shrink. */
  shrunk: { file: string; rule: string; allowed: number; found: number }[]
}

export function compareWithBaseline(found: Baseline, baseline: Baseline): Comparison {
  const exceeded: Comparison['exceeded'] = []
  const shrunk: Comparison['shrunk'] = []
  for (const [file, rules] of Object.entries(found)) {
    for (const [rule, count] of Object.entries(rules)) {
      const allowed = baseline[file]?.[rule] ?? 0
      if (count > allowed) exceeded.push({ file, rule, allowed, found: count })
    }
  }
  for (const [file, rules] of Object.entries(baseline)) {
    for (const [rule, allowed] of Object.entries(rules)) {
      const count = found[file]?.[rule] ?? 0
      if (count < allowed) shrunk.push({ file, rule, allowed, found: count })
    }
  }
  return { exceeded, shrunk }
}
