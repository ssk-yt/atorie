import { limitAsync } from 'es-toolkit/promise'

import { sfntFont } from '#core/text/font/woff2'

/**
 * Font files a resolver downloads at once (fork). A CJK family comes in a hundred files a weight,
 * and a page set in a few of them asks for thousands together, more than a browser holds in
 * flight: past its limit requests fail, and their text draws without its faces.
 */
export const MAX_CONCURRENT_FONT_DOWNLOADS = 12
/**
 * How long a file that could not be had is not asked for again (fork). A CDN answers "not found"
 * for a file it has now and then, and text in it would otherwise stay without its glyphs.
 */
const RETRY_FILE_MS = 10_000

/**
 * Font files downloaded, or downloading, by URL (fork). A variable family's weights share its
 * files, and every request for more characters asks again for the files it already has: a page
 * of Japanese text asked for each of Noto Sans JP's files some fifty times. One that could not
 * be had is asked for again after a while.
 */
export class FontFiles {
  private readonly files = new Map<string, Promise<ArrayBuffer | null>>()
  /** When each file that could not be had was asked for. */
  private readonly failed = new Map<string, number>()
  /** One font file as a TrueType font, `null` when it cannot be had; a few at a time. */
  private readonly fetchFile: (url: string, init: RequestInit) => Promise<ArrayBuffer | null>

  constructor(fetchRemote: (url: string, init: RequestInit) => Promise<Response>) {
    this.fetchFile = limitAsync(async (url: string, init: RequestInit) => {
      const response = await fetchRemote(url, init)
      return response.ok ? sfntFont(await response.arrayBuffer()) : null
    }, MAX_CONCURRENT_FONT_DOWNLOADS)
  }

  download(url: string, init: RequestInit): Promise<ArrayBuffer | null> {
    const known = this.files.get(url)
    const failedAt = this.failed.get(url)
    if (known && (failedAt === undefined || Date.now() - failedAt < RETRY_FILE_MS)) return known
    this.failed.delete(url)
    // Shared by whoever asks next, so it is not cut short by the first caller's signal.
    const download = this.fetchFile(url, { ...init, signal: null }).catch(() => null)
    this.files.set(url, download)
    void download.then((font) => {
      if (!font) this.failed.set(url, Date.now())
      return undefined
    })
    return download
  }

  clear(): void {
    this.files.clear()
    this.failed.clear()
  }
}
