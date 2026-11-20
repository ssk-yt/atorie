#!/usr/bin/env bun
/**
 * Compiles every Vue component's template the way Vite does, and fails on the first one that does
 * not compile. Type checking and lint read templates leniently: a formatter that split two
 * statements of an inline handler onto two lines passed both, while the app no longer started.
 */
import { join } from 'node:path'

import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'

import { resolveWorkspaceRoot } from '@open-pencil/package-artifacts-tools'

const root = await resolveWorkspaceRoot(import.meta.dir)
const files = new Bun.Glob('src/**/*.vue').scan({ cwd: root })
let checked = 0
const failures: string[] = []

for await (const file of files) {
  const path = join(root, file)
  const { descriptor, errors } = parse(await Bun.file(path).text(), { filename: path })
  const problems: string[] = errors.map(String)
  if (descriptor.template) {
    const script =
      descriptor.scriptSetup || descriptor.script ? compileScript(descriptor, { id: file }) : null
    const compiled = compileTemplate({
      id: file,
      filename: path,
      source: descriptor.template.content,
      compilerOptions: { bindingMetadata: script?.bindings, prefixIdentifiers: true, isTS: true }
    })
    for (const error of compiled.errors)
      problems.push(typeof error === 'string' ? error : error.message)
  }
  checked++
  if (problems.length > 0) failures.push(`${file}\n  ${problems.join('\n  ')}`)
}

if (failures.length > 0) {
  console.error(failures.join('\n'))
  console.error(`\n${failures.length} of ${checked} components do not compile.`)
  process.exit(1)
}
console.log(`All ${checked} components compile.`)
