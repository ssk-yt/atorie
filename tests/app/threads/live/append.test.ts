import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'

import { DATA_HANDLERS } from '@/app/threads/live/data-handlers'
import { openThreadsRoom } from '@/app/threads/live/room'

const DOC = 'd_00000000000000ae'
const THREAD = 't_0123456789abcdef'

test('new lines are written though earlier ones kept in Cloud cannot be read now', async () => {
  const room = openThreadsRoom(DOC)
  await room.ready
  room.doc.getArray(`threadLines:${THREAD}`).push([{ moved: 'a'.repeat(64), count: 3 }])
  const line = { uuid: 'new', cli: 'claude', type: 'assistant', ts: '', raw: '{}' }
  const append = DATA_HANDLERS['data.lines.append']
  await append({ documentId: DOC, threadId: THREAD, lines: [line] })
  // Sent again after an answer that came too late, it is there once.
  await append({ documentId: DOC, threadId: THREAD, lines: [line] })
  expect(room.lines(THREAD).map((each) => each.uuid)).toEqual(['new'])
  await expect(
    DATA_HANDLERS['data.lines.load']({ documentId: DOC, threadId: THREAD })
  ).rejects.toThrow()
})
