#!/usr/bin/env bun
/**
 * The fork's lint gate: runs the same Oxlint passes as `bun run lint` (the structure pass over the
 * repository, then the type-aware pass over the sources) and fails only on
 * findings beyond `baseline.json`, the debt the threads mock carries until it is replaced (its Tip
 * labels move into i18n when the components are wired, 07 §5). `--update` writes the current
 * findings as the new baseline; the baseline should only ever shrink. `--changed <commit>` reads only
 * the files changed since then, for a machine too small for the whole repository
 * (`tools/dev/local-ci/run.sh`).
 */
import { join } from 'node:path'

import { Glob } from 'bun'
import { compact } from 'es-toolkit'
import * as v from 'valibot'

import { resolveWorkspaceRoot } from '@open-pencil/package-artifacts-tools'

import {
  baselineSchema,
  compareWithBaseline,
  countFindings,
  diagnosticsSchema,
  mergeDiagnostics,
  type Baseline,
  type Diagnostic
} from './baseline'

const root = await resolveWorkspaceRoot(import.meta.dir)
const baselinePath = join(root, 'tools/checks/fork-lint/baseline.json')
const update = process.argv.includes('--update')
const changedAt = process.argv.indexOf('--changed')
const since = changedAt === -1 ? undefined : process.argv[changedAt + 1]
if (changedAt !== -1 && (!since || update)) {
  console.error('--changed takes a commit, and cannot go with --update')
  process.exit(1)
}

/**
 * The arguments `lint:structure` and `lint` give Oxlint (`package.json`), with JSON output. No shell
 * expands a pattern here, and Oxlint finds nothing under one left as it is.
 */
const PASSES = [
  ['.'],
  [
    '--type-aware',
    '--type-check',
    'src',
    ...new Glob('packages/*/src').scanSync({ cwd: root, onlyFiles: false }),
    'packages/docs/.vitepress/theme/landing',
    '--ignore-pattern',
    'packages/test-support/**'
  ]
]

function git(...args: string[]): string[] {
  const run = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'inherit' })
  if (run.exitCode !== 0) process.exit(1)
  return compact(run.stdout.toString().split('\n'))
}

/** The same passes over the files changed since `commit`, those not yet committed among them. */
function changedPasses(commit: string) {
  const files = [
    ...git('diff', '--name-only', '--diff-filter=d', commit),
    ...git('ls-files', '--others', '--exclude-standard')
  ].filter((file) => /\.([cm]?[jt]sx?|vue)$/.test(file))
  const sources = files.filter((file) =>
    /^(src|packages\/(?!test-support\/)[^/]+\/src)\//.test(file)
  )
  const passes = [files, sources.length > 0 ? ['--type-aware', '--type-check', ...sources] : []]
  return { files: new Set(files), passes: passes.filter((pass) => pass.length > 0) }
}

function lintPass(args: string[]): Diagnostic[] {
  const run = Bun.spawnSync(
    ['bunx', 'oxlint', '-c', 'oxlint.json', '--deny-warnings', '-f', 'json', ...args],
    {
      cwd: root,
      stdout: 'pipe',
      stderr: 'inherit'
    }
  )
  const report = v.safeParse(
    v.pipe(v.string(), v.parseJson(), diagnosticsSchema),
    run.stdout.toString()
  )
  if (!report.success) {
    console.error(`Oxlint did not produce a JSON report for: ${args.join(' ')}`)
    process.exit(1)
  }
  return report.output.diagnostics
}

const changed = since ? changedPasses(since) : undefined
const diagnostics = mergeDiagnostics((changed?.passes ?? PASSES).map(lintPass))
const found = countFindings(diagnostics)

if (update) {
  const sorted: Baseline = Object.fromEntries(
    Object.entries(found).toSorted(([a], [b]) => a.localeCompare(b))
  )
  await Bun.write(baselinePath, `${JSON.stringify(sorted, null, 2)}\n`)
  console.log(`Wrote ${diagnostics.length} findings to the lint baseline.`)
  process.exit(0)
}

const file = Bun.file(baselinePath)
const baseline = (await file.exists())
  ? v.parse(v.pipe(v.string(), v.parseJson(), baselineSchema), await file.text())
  : {}
const { exceeded, shrunk } = compareWithBaseline(found, baseline)

for (const { file: name, rule, allowed, found: count } of shrunk) {
  // A file not read has no findings to compare.
  if (changed && !changed.files.has(name)) continue
  console.log(
    `Fixed: ${name} ${rule} (${allowed} → ${count}); run with --update to lower the baseline.`
  )
}
if (exceeded.length > 0) {
  const byKey = new Set(exceeded.map(({ file: name, rule }) => `${name}\u0000${rule}`))
  for (const diagnostic of diagnostics) {
    if (byKey.has(`${diagnostic.filename}\u0000${diagnostic.code}`)) {
      console.error(`${diagnostic.filename}: ${diagnostic.code} ${diagnostic.message}`)
    }
  }
  console.error(`\n${exceeded.length} file and rule pairs have new lint findings.`)
  process.exit(1)
}
console.log(`Lint passed (${diagnostics.length} findings, all in the baseline).`)
