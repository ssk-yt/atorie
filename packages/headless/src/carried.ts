/**
 * What drawing needs that a compiled Companion carries inside: `tools/dev/atorie-companion/build.ts`
 * puts the files' places in this module. Run from the repository, it carries none and the packages'
 * own files are read.
 */
export interface CarriedAssets {
  /** CanvasKit's WebAssembly. */
  canvaskit: string
  /** The bundled fonts by file name (`InterVariable.ttf`). */
  fonts: Record<string, string>
}

export const CARRIED_ASSETS: CarriedAssets | null = null
