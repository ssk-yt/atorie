import { describe, expect, test } from 'bun:test'

import { readInboxSchema } from '#cloud/contract'
import * as v from 'valibot'

describe('thread inbox contract', () => {
  test('marking everything read stays everything, and a list stays that list', () => {
    expect(v.parse(readInboxSchema, { all: true })).toEqual({ all: true })
    const notice = crypto.randomUUID()
    expect(v.parse(readInboxSchema, { notices: [notice] })).toEqual({
      notices: [notice],
      commentThreads: []
    })
  })
})
