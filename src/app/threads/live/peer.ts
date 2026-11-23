import { randomHex } from '@open-pencil/std/random'

/**
 * This page's ID among the machines a document's threads reach: the Companion records it as a
 * run's runner (03 §2.7), and what this page streams of its runs carries it (03 §4.3).
 */
export const PEER_ID = randomHex(8)
