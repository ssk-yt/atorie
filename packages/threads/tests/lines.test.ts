import { describe, expect, test } from 'bun:test'

import { sessionEntries, shareableLines } from '#threads/threads/lines'
import * as v from 'valibot'

const entry = (
  type: string,
  uuid: string | undefined,
  parentUuid: string | null,
  extra: Record<string, unknown> = {}
) => ({
  type,
  ...(uuid ? { uuid } : {}),
  parentUuid,
  ...extra
})
const parentOf = (raw: string) =>
  v.parse(v.looseObject({ parentUuid: v.nullable(v.string()) }), JSON.parse(raw)).parentUuid

describe('shareable session lines', () => {
  // Claude Code chains attachments between a message and its reply; resuming walks the chain back,
  // so dropping them must not cut it (07 §4, the passphrase test failed this way).
  test('links each shared line to the shared line before it, past the lines left out', () => {
    const { lines, tip } = shareableLines(
      [
        entry('user', 'u1', null, { message: { role: 'user', content: 'hi' } }),
        entry('attachment', 'a1', 'u1', { attachment: {} }),
        entry('attachment', 'a2', 'a1', { attachment: {} }),
        entry('last-prompt', undefined, null),
        entry('assistant', 'm1', 'a2', { message: { role: 'assistant', content: [] } }),
        entry('cost-state', undefined, null)
      ],
      { cli: 'claude', runId: 'r_00000001', tip: null, author: 'sskyt' }
    )
    expect(lines.map((line) => line.uuid)).toEqual(['u1', 'm1'])
    expect(lines.map((line) => parentOf(line.raw))).toEqual([null, 'u1'])
    expect(lines[0]?.author).toBe('sskyt')
    expect(tip).toBe('m1')
  })

  test("leaves out what Claude Code writes as the agent's while it resumes", () => {
    const said = (uuid: string, model: string, text: string) =>
      entry('assistant', uuid, null, { message: { model, content: [{ type: 'text', text }] } })
    const { lines } = shareableLines(
      [
        said('a', '<synthetic>', 'No response requested.'),
        said('b', '<synthetic>', 'API Error: overloaded'),
        said('c', 'claude-opus-5-6', 'No response requested.')
      ],
      { cli: 'claude', runId: 'r_00000001', tip: null }
    )
    expect(lines.map((line) => line.uuid)).toEqual(['b', 'c'])
  })

  test('continues the chain from the last shared line of an earlier run', () => {
    const { lines } = shareableLines([entry('user', 'u2', 'cost-entry-of-last-run')], {
      cli: 'claude',
      runId: 'r_00000002',
      tip: 'm1'
    })
    expect(parentOf(lines[0]?.raw ?? '{}')).toBe('m1')
  })

  test('reads the shared lines back as the session entries they were', () => {
    const { lines } = shareableLines([entry('user', 'u1', null), entry('assistant', 'm1', 'u1')], {
      cli: 'claude',
      runId: 'r_00000001',
      tip: null
    })
    expect(sessionEntries(lines).map((e) => e.uuid)).toEqual(['u1', 'm1'])
  })
})
