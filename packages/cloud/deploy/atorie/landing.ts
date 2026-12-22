/**
 * Atorie's front page (fork, docs/07 §9.1): what the app is, its download, and its releases. It
 * answers at / and /welcome for whoever is not signed in, and at /download for everyone. Its files
 * are in `download/`, which deploy.sh puts beside the built site.
 */

export type LandingEnv = {
  ASSETS: { fetch(request: URL): Promise<Response> }
  RELEASES: { get(key: string): Promise<{ text(): Promise<string> } | null> }
}

/** The list `tools/dev/atorie-desktop/release.sh` writes with each published version. */
export const RELEASES_KEY = 'desktop/releases.json'

/** Where the page takes the list, as data its script reads. */
const RELEASES_MARK = '<!-- releases -->'

/**
 * Whether the browser holds a session, by Better Auth's cookie alone: asking the database would
 * wake it for every visit. One that has ended opens the editor, which checks it and leaves for
 * /welcome, whose own page then says to sign in.
 */
function holdsSession(request: Request): boolean {
  return /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=[^;\s]/.test(
    request.headers.get('Cookie') ?? ''
  )
}

/** Whether a request is answered with the front page rather than by Cloud. */
export function showsLanding(request: Request): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false
  const url = new URL(request.url)
  if (url.pathname === '/download') return true
  // An address with a query asks the editor for something, as `/?local` does.
  if (url.pathname !== '/welcome' && (url.pathname !== '/' || url.search)) return false
  return !holdsSession(request)
}

export async function landingPage(request: Request, env: LandingEnv): Promise<Response> {
  const [page, releases] = await Promise.all([
    env.ASSETS.fetch(new URL('/download/index.html', request.url)),
    // Without the list, the page still offers the newest build.
    env.RELEASES.get(RELEASES_KEY).then(
      (list) => list?.text() ?? '[]',
      () => '[]'
    )
  ])
  if (!page.ok) return new Response('Not found', { status: 404 })
  const data = `<script type="application/json" id="releases">${releases.replaceAll('<', '\\u003c')}</script>`
  const html = (await page.text()).replace(RELEASES_MARK, () => data)
  return new Response(request.method === 'HEAD' ? null : html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // The same address is the editor once someone signs in.
      'Cache-Control': 'private, no-store',
      Vary: 'Cookie',
      'Content-Security-Policy':
        "script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      'Strict-Transport-Security': 'max-age=31536000',
      'Referrer-Policy': 'strict-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow, noarchive'
    }
  })
}
