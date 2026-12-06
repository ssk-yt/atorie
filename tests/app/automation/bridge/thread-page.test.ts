import { describe, expect, test } from 'bun:test'

import { withThreadPage } from '@/app/automation/bridge/handlers'

const CHAT = '0123456789abcdef'
const THREAD = { session: 'session-t', kind: 'mcp', chat: CHAT }
/** The thread `CHAT` was started on page 0:5; no other chat has a page. */
const pageOf = (chat: string | undefined) => (chat === CHAT ? '0:5' : undefined)

describe('a thread’s agent works on its own page (fork)', () => {
  test('a call that names no page goes to the page its thread was started on', () => {
    expect(withThreadPage({ id: '1:2', agent: THREAD }, pageOf)).toEqual({
      id: '1:2',
      agent: THREAD,
      page_id: '0:5'
    })
  })

  test('a call that names a page or a document keeps it', () => {
    const page = { page_id: '0:9', agent: THREAD }
    expect(withThreadPage(page, pageOf)).toBe(page)
    const document = { document_id: 'tab-2', agent: THREAD }
    expect(withThreadPage(document, pageOf)).toBe(document)
  })

  test('another agent’s call, or a thread’s with no page, follows the page shown', () => {
    const other = { agent: { session: 'session-a', kind: 'mcp' } }
    expect(withThreadPage(other, pageOf)).toBe(other)
    const older = { agent: { ...THREAD, chat: 'fedcba9876543210' } }
    expect(withThreadPage(older, pageOf)).toBe(older)
  })
})
