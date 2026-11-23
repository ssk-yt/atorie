import type * as Frame from './frame'

/**
 * The module that mounts code layers in frames, loaded the first time one is checked: it inlines
 * the bundled frame runtime (`ofl.ts?script`), which only Vite can build, so what imports the
 * code-layer tools statically, such as the automation handlers, loads without it.
 */
export function loadCodeLayerFrames(): Promise<typeof Frame> {
  return import('./frame')
}
