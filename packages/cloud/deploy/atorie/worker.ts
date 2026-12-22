import { createCloudflareCloud } from '@open-pencil/cloud/runtime/cloudflare'

import { COMPANION_ROUTE, remoteCompanion, type RemoteCompanionEnv } from './companion'
import { landingPage, RELEASES_KEY, showsLanding, type LandingEnv } from './landing'
import config from './openpencil-cloud.toml'
import { usagePage, type UsageEnv } from './usage'

const cloud = createCloudflareCloud(config)

/** The bucket of Companion builds the Worker serves at /downloads/ (fork, docs/07 §9.1). */
type ReleaseBucket = {
  get(key: string): Promise<{
    body: ReadableStream
    size: number
    httpEtag: string
    httpMetadata?: { contentType?: string }
    text(): Promise<string>
  } | null>
}

const DOWNLOADS = '/downloads/'

/** The update feeds every Companion and desktop app reads: always asked again. */
const FEEDS = new Set([
  'companion.json',
  'desktop/latest.json',
  'desktop/nightly.json',
  RELEASES_KEY
])

function cacheControl(key: string): string {
  if (FEEDS.has(key)) return 'no-cache'
  // A build under its version's folder never changes; the newest under a first download's name
  // (at the top, `atorie-companion.exe`, `atorie-setup.exe`) moves.
  if (key.startsWith('companion/') || key.startsWith('desktop/'))
    return 'public, max-age=31536000, immutable'
  return 'public, max-age=300'
}

/**
 * A Companion or desktop build, an update feed, or the newest build under its first download's
 * name.
 */
async function download(key: string, bucket: ReleaseBucket, head: boolean): Promise<Response> {
  const object = key.includes('..') ? null : await bucket.get(key)
  if (!object) return new Response('Not found', { status: 404 })
  const name = key.split('/').at(-1) ?? key
  const headers = new Headers({
    'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
    'Content-Length': String(object.size),
    ETag: object.httpEtag,
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Cache-Control': cacheControl(key)
  })
  if (!FEEDS.has(key)) headers.set('Content-Disposition', `attachment; filename="${name}"`)
  return new Response(head ? null : object.body, { headers })
}

export default {
  ...cloud.worker,
  fetch(
    request: Request,
    env: Record<string, unknown> &
      UsageEnv &
      RemoteCompanionEnv &
      LandingEnv & { RELEASES: ReleaseBucket },
    context: never
  ) {
    if (showsLanding(request)) return landingPage(request, env)
    const url = new URL(request.url)
    if (url.pathname === COMPANION_ROUTE && request.method === 'GET')
      return remoteCompanion(request, env, async (session) => {
        const answer = await cloud.worker.fetch?.(session as never, env as never, context)
        return answer ?? new Response(null, { status: 500 })
      })
    if (url.pathname === '/usage' && request.method === 'GET')
      return usagePage(request, env, async () => {
        const ready = await cloud.worker.fetch?.(
          new Request(new URL('/ready', url)) as never,
          env as never,
          context
        )
        return ready ?? new Response(null, { status: 500 })
      })
    if (
      url.pathname.startsWith(DOWNLOADS) &&
      (request.method === 'GET' || request.method === 'HEAD')
    )
      return download(url.pathname.slice(DOWNLOADS.length), env.RELEASES, request.method === 'HEAD')
    return (
      cloud.worker.fetch?.(request as never, env as never, context) ??
      new Response(null, { status: 500 })
    )
  }
}
export const CollaborationRelayObject = cloud.CollaborationRelayObject
