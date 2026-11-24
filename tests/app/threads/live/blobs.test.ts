import { describe, expect, test } from 'bun:test'

import type { TranscriptLine } from '@open-pencil/threads/protocol'

import { blobsNamed } from '@/app/threads/live/blobs'

const hash = (digit: string) => digit.repeat(64)

function line(fields: Partial<TranscriptLine>): TranscriptLine {
  return { uuid: crypto.randomUUID(), cli: 'claude', type: 'user', ts: '', raw: '{}', ...fields }
}

describe('the blobs a document’s threads name (docs/06 §1.3)', () => {
  test('are what messages attached and what the Companion moved out of lines, once each', () => {
    const named = blobsNamed([
      line({
        author: 'sskyt',
        attachments: {
          text: 'see',
          images: [{ sha256: hash('a'), mediaType: 'image/png' }],
          files: [{ name: 'a.txt', sha256: hash('b'), mediaType: 'text/plain', bytes: 3 }]
        }
      }),
      line({ raw: `{"text":"[image sha256:${hash('c')} type:image/webp omitted]"}` }),
      line({
        raw: `{"text":"[tool result sha256:${hash('d')} omitted] [tool result sha256:${hash('a')} omitted]"}`
      })
    ])
    expect(named.toSorted()).toEqual([hash('a'), hash('b'), hash('c'), hash('d')])
  })
})
