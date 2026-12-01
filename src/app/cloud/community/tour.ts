import { fetchCommunityExample, fetchCommunityTour } from '@open-pencil/cloud/client'

import { APP_VERSION } from '@/app/runtime/version'
import { OFFICIAL_CLOUD_URL } from '@/constants'

import { cloudFetch } from '../sessions/connection'

/** The tour the app carries, beside its own files (fork). */
const BUNDLED_TOUR_PATH = '/demo.fig'

/**
 * The tour, from the official Cloud server's community gallery: the version named for this
 * release when the gallery has one, else the tour as it is now. Without a gallery, as Atorie's
 * Cloud has none, the tour the app carries (fork); null when that is missing too.
 * The desktop app fetches it without the webview's CORS, as it does every Cloud request, since
 * the server and its storage list only web origins.
 */
export async function fetchOfficialTour(): Promise<Uint8Array | null> {
  const tour = await fetchCommunityTour(OFFICIAL_CLOUD_URL, {
    version: APP_VERSION,
    fetch: cloudFetch
  }).catch((error: unknown) => {
    console.warn('[Tour] The gallery has no tour to give:', error)
    return null
  })
  return tour?.bytes ?? (await bundledTour())
}

/**
 * The tour the app carries (fork): Atorie's Cloud keeps no gallery, so the tour is the file the
 * app is built with, served beside it.
 */
async function bundledTour(): Promise<Uint8Array | null> {
  const response = await fetch(new URL(BUNDLED_TOUR_PATH, location.href))
  return response.ok ? new Uint8Array(await response.arrayBuffer()) : null
}

/**
 * A document of the official Cloud server's gallery by its name, such as the board the docs
 * landing shows, as `fetchOfficialTour` gives the tour: the version named for this release when
 * the gallery has one, else as it is now. Null when the gallery holds no such document.
 */
export async function fetchOfficialExample(name: string): Promise<Uint8Array | null> {
  const example = await fetchCommunityExample(OFFICIAL_CLOUD_URL, name, {
    version: APP_VERSION,
    fetch: cloudFetch
  })
  return example?.bytes ?? null
}
