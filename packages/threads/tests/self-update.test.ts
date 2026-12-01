import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync, sign } from 'node:crypto'

import { isOtherBuild, verifiedPayload } from '#threads/server/self-update'
import { fromUint8Array } from 'js-base64'

/* A Companion updating itself (fork): only a manifest signed with Atorie's key is believed. */

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const PAYLOAD = JSON.stringify({
  build: '2026-12-01T16:00:00Z',
  files: {
    'win32-x64': {
      path: '/downloads/companion/2026-12-01T16:00:00Z/atorie-companion.exe',
      sha256: 'a'.repeat(64),
      size: 129_000_000
    }
  }
})
const signed = (payload: string, key = privateKey) =>
  JSON.stringify({ payload, signature: fromUint8Array(sign(null, Buffer.from(payload), key)) })

describe('the newest build’s manifest', () => {
  test('is believed when Atorie’s key signed it', () => {
    expect(verifiedPayload(signed(PAYLOAD), publicKey)?.build).toBe('2026-12-01T16:00:00Z')
  })

  test('is not when another key signed it, or it was changed after', () => {
    const other = generateKeyPairSync('ed25519').privateKey
    expect(verifiedPayload(signed(PAYLOAD, other), publicKey)).toBeNull()
    const signature = fromUint8Array(sign(null, Buffer.from(PAYLOAD), privateKey))
    const changed = PAYLOAD.replace('a'.repeat(64), 'b'.repeat(64))
    expect(verifiedPayload(JSON.stringify({ payload: changed, signature }), publicKey)).toBeNull()
  })

  test('is not when a build lives elsewhere than the server’s downloads', () => {
    const elsewhere = PAYLOAD.replace('/downloads/companion/', 'https://example.com/')
    expect(verifiedPayload(signed(elsewhere), publicKey)).toBeNull()
  })
})

describe('whether to update', () => {
  test('another build than this one is put in place, a later one or one taken back to', () => {
    expect(isOtherBuild('2026-12-02T00:00:00Z', '2026-12-01T16:00:00Z')).toBe(true)
    expect(isOtherBuild('2026-11-30T00:00:00Z', '2026-12-01T16:00:00Z')).toBe(true)
    expect(isOtherBuild('2026-12-01T16:00:00Z', '2026-12-01T16:00:00Z')).toBe(false)
  })

  test('a Companion not built for release never updates itself', () => {
    expect(isOtherBuild('2026-12-02T00:00:00Z', '')).toBe(false)
  })
})
