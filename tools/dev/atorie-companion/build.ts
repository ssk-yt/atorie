#!/usr/bin/env bun
// Compiles the Companion into one executable that opens `editor` and pairs with it (docs/07 §9.1).
// It carries the editor's MCP server inside (`packages/threads/src/server/editor-bridge.ts`),
// and headless Atorie (`atorie mcp`, `entry.ts`), whose sources take things a plain
// `bun build --compile` leaves out, handled below.
//
//   bun tools/dev/atorie-companion/build.ts <editor URL> <bun target> <out file> [build time]
//
// The build time (an ISO timestamp) is the version the Companion gives. People get it inside the
// desktop app only; `remote.sh` keeps one on the owner's machine for their other devices.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { describeHeadlessMCP } from '@open-pencil/headless/describe'

import { carryAgentBrowser } from './agent-browser'
import { carryHeadlessAssets } from './headless-assets'

const [editor, target, outfile, build = ''] = process.argv.slice(2)
if (!editor || !target || !outfile) {
  console.error('usage: build.ts <editor URL> <bun target> <out file>')
  process.exit(2)
}
/** The desktop app's icon when it was generated (`generate:icons --target desktop`), else the site's. */
function windowsIcon(): string {
  const desktop = resolve(repo, 'desktop/icons/icon.ico')
  return existsSync(desktop) ? desktop : resolve(repo, 'public/favicon.ico')
}

const repo = Bun.spawnSync(['git', 'rev-parse', '--show-toplevel'], { cwd: import.meta.dir })
  .stdout.toString()
  .trim()

const carried = mkdtempSync(join(tmpdir(), 'atorie-agent-browser-'))
const agentBrowser = await carryAgentBrowser(target, carried)
const manifest = await describeHeadlessMCP(build || '0.0.0')
const headlessAssets = await carryHeadlessAssets(repo)
const result = await Bun.build({
  entrypoints: [resolve(repo, 'tools/dev/atorie-companion/entry.ts')],
  target: 'bun',
  define: {
    'process.env.ATORIE_EDITOR_URL': JSON.stringify(new URL(editor).origin),
    'process.env.ATORIE_COMPANION_COMPILED': '"1"',
    'process.env.ATORIE_COMPANION_BUILD': JSON.stringify(build)
  },
  plugins: [
    {
      name: 'atorie-companion',
      setup(build) {
        // Vite's `?raw` imports, as the packages' sources read their schemas: the file's text.
        build.onResolve({ filter: /\?raw$/ }, (args) => ({
          path: resolve(dirname(args.importer), args.path.replace(/\?raw$/, '')),
          namespace: 'raw'
        }))
        build.onLoad({ filter: /.*/, namespace: 'raw' }, async (args) => ({
          contents: await Bun.file(args.path).text(),
          loader: 'text'
        }))
        // The agent-browser its agents look at web pages with, inside the executable.
        build.onLoad({ filter: /threads[\\/]src[\\/]browser[\\/]carried\.ts$/ }, () => ({
          contents: agentBrowser,
          loader: 'js'
        }))
        // What headless Atorie draws with, inside as well.
        build.onLoad({ filter: /headless[\\/]src[\\/]carried\.ts$/ }, () => ({
          contents: headlessAssets,
          loader: 'js'
        }))
        // What headless Atorie says of itself, for the part of it that is small to answer.
        build.onLoad({ filter: /headless[\\/]src[\\/]manifest\.ts$/ }, () => ({
          contents: `export const MANIFEST = ${JSON.stringify(manifest)}`,
          loader: 'js'
        }))
        // ELK lays diagrams out in a worker, whose file the executable carries as well.
        build.onLoad({ filter: /layout[\\/]arrange[\\/]elk\.js$/ }, async (args) => {
          const source = await Bun.file(args.path).text()
          const beside = 'new URL("./worker.js", import.meta.url)'
          if (!source.includes(beside))
            throw new Error('elk.js no longer starts its worker this way')
          return {
            contents:
              'import elkWorker from "elkjs/lib/elk-worker.min.js" with { type: "file" };\n' +
              source.replace(beside, 'elkWorker'),
            loader: 'js'
          }
        })
        // HarfBuzz, which reads the glyphs of fonts, finds its WebAssembly beside its own file.
        build.onLoad({ filter: /harfbuzzjs[\\/]dist[\\/]harfbuzz\.js$/ }, async (args) => {
          const source = await Bun.file(args.path).text()
          const beside = 'new URL("harfbuzz.wasm",import.meta.url).href'
          if (!source.includes(beside))
            throw new Error('harfbuzz.js no longer finds its wasm this way')
          return {
            contents:
              'import { pathToFileURL } from "node:url";\n' +
              'import harfbuzzWasm from "./harfbuzz.wasm" with { type: "file" };\n' +
              source.replace(beside, 'pathToFileURL(harfbuzzWasm).href'),
            loader: 'js'
          }
        })
        // css-tree reads its data with `require` at run time, which an executable has no files
        // for; its own builds for browsers carry the data inside (its package.json `browser`).
        build.onLoad({ filter: /css-tree[\\/]lib[\\/](data|version)\.js$/ }, async (args) => ({
          contents: await Bun.file(
            args.path.replace(/lib([\\/](?:data|version)\.js)$/, 'dist$1')
          ).text(),
          loader: 'js'
        }))
        // The layout engine reads its WebAssembly from beside its own file, which the executable
        // carries as an embedded file instead.
        build.onLoad({ filter: /taffy[\\/]dist[\\/]taffy\.js$/ }, async (args) => {
          const source = await Bun.file(args.path).text()
          const beside = 'var MODULE_URL = new URL("./taffy.wasm", import.meta.url);'
          const read = 'await readFile(MODULE_URL)'
          if (!source.includes(beside) || !source.includes(read))
            throw new Error('taffy.js no longer loads its wasm this way')
          return {
            contents:
              'import taffyWasm from "./taffy.wasm" with { type: "file" };\n' +
              source
                .replace(beside, 'var MODULE_URL = { protocol: "file:" };')
                .replace(read, 'await Bun.file(taffyWasm).arrayBuffer()'),
            loader: 'js'
          }
        })
      }
    }
  ],
  compile: {
    target,
    outfile,
    // Named and drawn as Atorie's, not as Bun, in Explorer and the Task Manager. Bun writes these
    // only when it compiles on Windows (the desktop build's CI does); elsewhere it refuses. The
    // console stays: run on its own, its window is how someone stops it; the desktop app starts it
    // with none.
    ...(target.includes('windows') &&
      process.platform === 'win32' && {
        windows: {
          title: 'Atorie Companion',
          description: 'Atorie Companion',
          publisher: 'Atorie',
          icon: windowsIcon()
        }
      })
  }
})
rmSync(carried, { recursive: true, force: true })
for (const log of result.logs) console.error(String(log))
if (!result.success) process.exit(1)
