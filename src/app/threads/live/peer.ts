import { useSessionStorage } from '@vueuse/core'

import { randomHex } from '@open-pencil/std/random'

/**
 * This page's ID among the machines a document's threads reach: the Companion records it as a
 * run's runner (03 §2.7), what this page streams of its runs carries it (03 §4.3), and so does its
 * presence. Kept for the tab, so a reload while a run goes on is still that run's page.
 */
export const PEER_ID = useSessionStorage('openfigma:threads:peer', randomHex(8)).value
