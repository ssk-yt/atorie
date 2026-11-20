import { describe, expect, test } from 'bun:test'

import type { SessionEntry } from '#threads/runners/types'
import { offloadEntry, restoreEntry, type BlobStore } from '#threads/threads/blobs'
import { encode } from 'js-base64'

function memoryStore() {
  const blobs = new Map<string, { mediaType: string; data: string }>()
  const store: BlobStore = {
    put: async (sha256, mediaType, data) => {
      blobs.set(sha256, { mediaType, data })
    },
    get: async (sha256) => blobs.get(sha256) ?? null
  }
  return { blobs, store }
}

const image = (data: string) => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/webp', data }
})

describe('blobs in the transcript', () => {
  test('images leave the line as marks and come back as they were', async () => {
    const { blobs, store } = memoryStore()
    const data = encode('webp bytes')
    const entry: SessionEntry = {
      type: 'user',
      uuid: 'u1',
      message: { role: 'user', content: [image(data), { type: 'text', text: 'Make it blue' }] }
    }
    const { entry: kept, images } = await offloadEntry(entry, store)
    expect(images).toHaveLength(1)
    expect(JSON.stringify(kept)).not.toContain(data)
    expect(JSON.stringify(kept)).toMatch(/\[image sha256:[0-9a-f]{64} type:image\/webp omitted\]/)
    expect(blobs.size).toBe(1)
    expect(await restoreEntry(kept, store)).toEqual(entry)
  })

  test('a tool result with images inside keeps small text inline', async () => {
    const { store } = memoryStore()
    const data = encode('png')
    const entry: SessionEntry = {
      type: 'user',
      uuid: 'u2',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: [{ type: 'text', text: 'exported' }, image(data)]
          }
        ]
      }
    }
    const { entry: kept } = await offloadEntry(entry, store)
    expect(JSON.stringify(kept)).toContain('exported')
    expect(JSON.stringify(kept)).not.toContain(data)
    expect(await restoreEntry(kept, store)).toEqual(entry)
  })

  test('a large structured tool result comes back structured', async () => {
    const { store } = memoryStore()
    const content = [{ type: 'text', text: 'y'.repeat(17_000) }]
    const entry: SessionEntry = {
      type: 'user',
      uuid: 'u3',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content }] }
    }
    const { entry: kept } = await offloadEntry(entry, store)
    expect(JSON.stringify(kept)).toMatch(/json omitted/)
    expect(await restoreEntry(kept, store)).toEqual(entry)
  })

  test('a blob that is gone leaves a note instead of failing the resume', async () => {
    const { blobs, store } = memoryStore()
    const entry: SessionEntry = {
      type: 'user',
      uuid: 'u4',
      message: { role: 'user', content: [image(encode('a'))] }
    }
    const { entry: kept } = await offloadEntry(entry, store)
    blobs.clear()
    expect(JSON.stringify(await restoreEntry(kept, store))).toContain('no longer available')
  })
})
