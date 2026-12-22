/** What the full server says of itself, which the front door says in its place. */
export interface HeadlessManifest {
  /** Its answer to `initialize`. */
  initialize: { protocolVersion: string; [key: string]: unknown }
  /** The protocol versions it takes. */
  protocolVersions: string[]
  tools: { name: string; [key: string]: unknown }[]
}

/**
 * The manifest of the build, which `tools/dev/atorie-companion/build.ts` puts in this module. Run
 * from the repository there is none, and the full server answers by itself.
 */
export const MANIFEST: HeadlessManifest | null = null
