import { createCloudflareCloud } from '@open-pencil/cloud/runtime/cloudflare'

import config from './openpencil-cloud.toml'

const cloud = createCloudflareCloud(config)

/** The bucket of Companion builds the Worker serves at /downloads/ (fork, docs/07 §9.1). */
type ReleaseBucket = {
  get(key: string): Promise<{
    body: ReadableStream
    size: number
    httpEtag: string
    httpMetadata?: { contentType?: string }
  } | null>
}

const DOWNLOADS = '/downloads/'

/** A build under its time never changes; the manifest is asked for afresh; the newest names move. */
function cacheControl(key: string): string {
  if (key.startsWith('companion/')) return 'public, max-age=31536000, immutable'
  if (key === 'companion.json') return 'no-cache'
  return 'public, max-age=300'
}

/** A Companion build, its manifest, or the newest build under its first download's name. */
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
  if (name !== 'companion.json')
    headers.set('Content-Disposition', `attachment; filename="${name}"`)
  return new Response(head ? null : object.body, { headers })
}

export default {
  ...cloud.worker,
  fetch(
    request: Request,
    env: Record<string, unknown> & { RELEASES: ReleaseBucket },
    context: never
  ) {
    const url = new URL(request.url)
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
