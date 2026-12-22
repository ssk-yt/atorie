// The agent-browser each Companion carries (docs/03 §1.7): the program for its target from npm,
// checked against the hashes here. To take a new version, change VERSION and the hashes
// (`npm view <package>@<version> dist.integrity`), then run the Companion's browser tests.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const VERSION = '0.45.1'
const REGISTRY = 'https://registry.npmjs.org'
/** By the start of Bun's target: npm's package, its hash, and the program inside. */
const PACKAGES = [
  {
    target: 'bun-windows-x64',
    name: '@agent-browser/cli-win32-x64-msvc',
    integrity:
      'sha512-9sarQzsBXqY5RqMi1ub+8IdPe6vHQMH9WaLEr3LQt2hnddsIV81EKLtXkhriAH9NbA36OWk4kb7VgTu9zs2Ydw==',
    program: 'agent-browser.exe'
  },
  {
    target: 'bun-darwin-arm64',
    name: '@agent-browser/cli-darwin-arm64',
    integrity:
      'sha512-aXZ6WQx0vTf+vnxytm1B7ycprkcJ82NA8PzCXj9XisvhTeD0OqlJGMeKxgXXtEdZWY1/CI0oEUbMotcX4p2mfg==',
    program: 'agent-browser'
  },
  {
    target: 'bun-linux-x64',
    name: '@agent-browser/cli-linux-x64-gnu',
    integrity:
      'sha512-Qx8QtvN/t893L5IlOCPhM5N36k0687ER++Ha+z/80i7k9WiFbEwYM/uPbBuJIRntuoc6mHI5TSxeBNFm4RaQvA==',
    program: 'agent-browser'
  }
]
/** The package the program's licenses are in. */
const MAIN = {
  name: 'agent-browser',
  integrity:
    'sha512-Uqhols+f/lDzeUCIfbqlAFuDg2i0BoPRLruFN+hoXJVsGENUVfB77Cgs0MI5WgtqIw3Jp+dWFqsgsI+MyaM/6Q=='
}
const LICENSES = [
  'LICENSE',
  'cli/src/native/a11y/LICENSE-axe-core.txt',
  'cli/src/native/a11y/LICENSE-axe-core-THIRD-PARTY.txt'
]

async function unpack(name: string, integrity: string): Promise<Map<string, File>> {
  const file = `${name.split('/').at(-1)}-${VERSION}.tgz`
  const response = await fetch(`${REGISTRY}/${name}/-/${file}`)
  if (!response.ok) throw new Error(`${name}@${VERSION}: ${response.status}`)
  const bytes = await response.bytes()
  const hash = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
  if (hash !== integrity) throw new Error(`${name}@${VERSION} is not the package expected`)
  return await new Bun.Archive(bytes).files()
}

function fileOf(files: Map<string, File>, path: string): File {
  const file = files.get(`package/${path}`)
  if (!file) throw new Error(`agent-browser ${VERSION} has no ${path}`)
  return file
}

/** Fetches the target's agent-browser into `folder`, and gives the module that carries it. */
export async function carryAgentBrowser(target: string, folder: string): Promise<string> {
  const wanted = PACKAGES.find((entry) => target.startsWith(entry.target))
  if (!wanted) throw new Error(`no agent-browser for ${target}`)
  const [own, main] = await Promise.all([
    unpack(wanted.name, wanted.integrity),
    unpack(MAIN.name, MAIN.integrity)
  ])
  await mkdir(folder, { recursive: true })
  const program = join(folder, wanted.program)
  await writeFile(program, await fileOf(own, `bin/${wanted.program}`).bytes())
  const licenses = await Promise.all(LICENSES.map((path) => fileOf(main, path).text()))
  return [
    `import file from ${JSON.stringify(program)} with { type: 'file' }`,
    `export const CARRIED = { version: ${JSON.stringify(VERSION)}, file, licenses: ${JSON.stringify(licenses.join('\n\n---\n\n'))} }`
  ].join('\n')
}
