#!/usr/bin/env bun
/**
 * The fork's lint gate: runs the same Oxlint invocation as `bun run lint` and fails only on
 * findings beyond `baseline.json`, the debt the threads mock carries until it is replaced (its Tip
 * labels move into i18n when the components are wired, 07 §5). `--update` writes the current
 * findings as the new baseline; the baseline should only ever shrink.
 */
import { join } from 'node:path'

import * as v from 'valibot'

import {
  baselineSchema,
  compareWithBaseline,
  countFindings,
  diagnosticsSchema,
  type Baseline
} from './baseline'

const root = join(import.meta.dir, '../../../..')
const baselinePath = join(import.meta.dir, '../baseline.json')
const update = process.argv.includes('--update')

const lint = Bun.spawnSync(
  [
    'bunx',
    'oxlint',
    '-c',
    'oxlint.json',
    '--deny-warnings',
    '--type-aware',
    '--type-check',
    '-f',
    'json',
    'src',
    'packages/*/src',
    'packages/docs/.vitepress/theme/landing',
    '--ignore-pattern',
    'packages/test-support/**'
  ],
  { cwd: root, stdout: 'pipe', stderr: 'inherit' }
)
const report = v.safeParse(
  v.pipe(v.string(), v.parseJson(), diagnosticsSchema),
  lint.stdout.toString()
)
if (!report.success) {
  console.error('Oxlint did not produce a JSON report.')
  process.exit(1)
}
const found = countFindings(report.output.diagnostics)

if (update) {
  const sorted: Baseline = Object.fromEntries(
    Object.entries(found).toSorted(([a], [b]) => a.localeCompare(b))
  )
  await Bun.write(baselinePath, `${JSON.stringify(sorted, null, 2)}\n`)
  console.log(`Wrote ${report.output.diagnostics.length} findings to the lint baseline.`)
  process.exit(0)
}

const file = Bun.file(baselinePath)
const baseline = (await file.exists())
  ? v.parse(v.pipe(v.string(), v.parseJson(), baselineSchema), await file.text())
  : {}
const { exceeded, shrunk } = compareWithBaseline(found, baseline)

for (const { file: name, rule, allowed, found: count } of shrunk) {
  console.log(
    `Fixed: ${name} ${rule} (${allowed} → ${count}); run with --update to lower the baseline.`
  )
}
if (exceeded.length > 0) {
  const byKey = new Set(exceeded.map(({ file: name, rule }) => `${name}\u0000${rule}`))
  for (const diagnostic of report.output.diagnostics) {
    if (byKey.has(`${diagnostic.filename}\u0000${diagnostic.code}`)) {
      console.error(`${diagnostic.filename}: ${diagnostic.code} ${diagnostic.message}`)
    }
  }
  console.error(`\n${exceeded.length} file and rule pairs have new lint findings.`)
  process.exit(1)
}
console.log(`Lint passed (${report.output.diagnostics.length} findings, all in the baseline).`)
