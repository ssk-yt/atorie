import { createBrowsers } from '#threads/browser/browsers'

import { sleep } from '@open-pencil/std/timing'

/** How long the stand-in's download shows, for a test to see it. */
const DOWNLOAD_MS = 1500

/**
 * What the stand-in agent opens web pages with (`echo-script.ts`): a machine with no browser until
 * the person lets it download one, and nothing really started or fetched.
 */
export function scriptedBrowsers(dataRoot: string) {
  let here: string | null = null
  return createBrowsers({
    executable: 'true',
    dataRoot,
    userConfig: '',
    resolve: async () => ({ addresses: ['93.184.216.34'], local: false }),
    find: () => here,
    download: async () => {
      await sleep(DOWNLOAD_MS)
      here = 'scripted'
    }
  })
}
