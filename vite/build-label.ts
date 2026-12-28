import { execFileSync } from 'node:child_process'

import type { Plugin } from 'vite'

import desktopConfig from '../desktop/tauri.atorie.conf.json' with { type: 'json' }

/** Fork: what `src/app/runtime/build.ts` shows as the version. */
export function buildLabel(root: string): string {
  try {
    const commit = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    return `${desktopConfig.version} (${commit})`
  } catch {
    // A source archive has no commit to name.
    return desktopConfig.version
  }
}

/**
 * Leaves the version beside the built site, so an open page can name the one it is offered. The
 * service worker does not keep it: its own copy would name the version already running.
 */
export function buildLabelPlugin(label: string): Plugin {
  return {
    name: 'atorie-build-label',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version: label })
      })
    }
  }
}
