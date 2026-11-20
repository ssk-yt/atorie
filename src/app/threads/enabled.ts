import { appRuntimeConfig } from '@/app/runtime/config'
import { companionConfigured } from '@/app/threads/companion/runtime'

/** Threads run for real: not the mock, and a Companion this page can reach (07 §4). */
export const threadsLive = !appRuntimeConfig.mockThreads && companionConfigured()

/** The threads UI shows: with fake data in the mock, or for real. */
export const threadsEnabled = appRuntimeConfig.mockThreads || threadsLive
