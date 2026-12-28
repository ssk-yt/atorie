/**
 * Atorie's own version, which people see (fork, docs/07 §9.1): the desktop app's number and the
 * commit it was built from, such as `0.1.17 (1f6af20)`, as the web app is deployed between desktop
 * releases. `APP_VERSION` stays upstream's, which the Cloud, the CLI and the MCP server compare.
 * Empty in tests and tools that run app code without the Vite define.
 */
export const BUILD_LABEL = typeof __ATORIE_BUILD__ === 'string' ? __ATORIE_BUILD__ : ''

/** Where a built site names its own version (`vite/build-label.ts`). */
const BUILD_LABEL_PATH = '/version.json'

/** The version the server has now, or null when it cannot be read. */
export async function latestBuildLabel(request: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await request(BUILD_LABEL_PATH, { cache: 'no-store' })
    if (!response.ok) return null
    const body: unknown = await response.json()
    if (typeof body !== 'object' || body === null || !('version' in body)) return null
    return typeof body.version === 'string' && body.version !== '' ? body.version : null
  } catch {
    // Offline, or a server that answers with a page: the offer goes without a number.
    return null
  }
}
