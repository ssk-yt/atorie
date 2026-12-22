/**
 * The agent-browser a compiled Companion carries: `tools/dev/atorie-companion/build.ts` puts the
 * target's in place of this module. Run from the repository, it carries none and uses the one on
 * the PATH.
 */
export interface CarriedBrowser {
  version: string
  /** The program, inside the executable. */
  file: string
  /** Its licenses, which go wherever it is copied to. */
  licenses: string
}

export const CARRIED: CarriedBrowser | null = null
