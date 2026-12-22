// What headless Atorie draws with, for the Companion to carry inside: CanvasKit's WebAssembly and
// the bundled fonts, which the packages read from their own folders when there are folders.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** The module that stands for `packages/headless/src/carried.ts` in the executable. */
export async function carryHeadlessAssets(repo: string): Promise<string> {
  const folder = join(repo, 'packages/core/assets')
  const fonts = (await readdir(folder)).filter((name) => /\.(ttf|woff2)$/.test(name)).toSorted()
  const embed = (name: string, path: string) =>
    `import ${name} from ${JSON.stringify(path)} with { type: 'file' }`
  return [
    embed('canvaskit', join(repo, 'packages/canvaskit/dist/canvaskit.wasm')),
    ...fonts.map((name, index) => embed(`font${index}`, join(folder, name))),
    `export const CARRIED_ASSETS = { canvaskit, fonts: { ${fonts
      .map((name, index) => `${JSON.stringify(name)}: font${index}`)
      .join(', ')} } }`
  ].join('\n')
}
