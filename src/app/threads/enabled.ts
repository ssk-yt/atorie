import { appRuntimeConfig } from '@/app/runtime/config'
import { IS_BROWSER } from '@/constants'

/**
 * Threads for real, not the mock (07 §4): readable with no Companion, as a guest on a link or a
 * viewer reads them; directing them waits for one (`availability.ts`).
 */
export const threadsLive = IS_BROWSER && !appRuntimeConfig.mockThreads

/** The threads UI shows: with fake data in the mock, or for real. */
export const threadsEnabled = appRuntimeConfig.mockThreads || threadsLive
