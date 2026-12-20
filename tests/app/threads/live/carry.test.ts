import { describe, expect, test } from 'bun:test'

import type { TranscriptLine } from '@open-pencil/threads/protocol'

import { linesToCarry } from '@/app/threads/live/carry'

const KB = 1024
/** What the frame adds around the lines is set aside from every limit. */
const limit = (bytes: number) => bytes + 64 * KB

/** A conversation as the CLI wrote it, each line following the one before. */
function conversation() {
  const lines: TranscriptLine[] = []
  function add(type: TranscriptLine['type'], entry: Record<string, unknown>, author?: string) {
    const uuid = `u${lines.length}`
    const parentUuid = lines.at(-1)?.uuid ?? null
    const line: TranscriptLine = {
      uuid,
      cli: 'claude',
      type,
      runId: 'r_00000001',
      ts: '2026-12-20T00:00:00.000Z',
      raw: JSON.stringify({ type, uuid, parentUuid, ...entry })
    }
    if (author) line.author = author
    lines.push(line)
    return uuid
  }
  return {
    lines,
    say: (text: string) => add('user', { message: { role: 'user', content: text } }, 'me'),
    reply: (text: string) =>
      add('assistant', { message: { role: 'assistant', content: [{ type: 'text', text }] } }),
    result: (size: number) =>
      add('user', {
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'x', content: 'r'.repeat(size) }]
        },
        toolUseResult: 'r'.repeat(size)
      }),
    summary: (uuids: string[]) =>
      add('system', {
        subtype: 'compact_boundary',
        compactMetadata: { preservedMessages: { uuids } }
      })
  }
}

const entries = (lines: TranscriptLine[]) => lines.map((line) => JSON.parse(line.raw))
const size = (lines: TranscriptLine[]) => JSON.stringify(lines).length

describe('what of a conversation goes to the Companion', () => {
  test('all of it, as it is, when it fits', () => {
    const { lines, say, reply, summary } = conversation()
    say('one')
    summary([])
    reply('two')
    expect(linesToCarry(lines)).toBe(lines)
  })

  test('from the last summary, with the messages it kept, when it does not', () => {
    const { lines, say, result, reply, summary } = conversation()
    say('old')
    result(200 * KB)
    summary([])
    say('older')
    result(200 * KB)
    const kept = reply('kept from before')
    summary([kept])
    reply('after')
    const carried = linesToCarry(lines, limit(100 * KB))
    expect(carried.map((line) => line.uuid)).toEqual(['u5', 'u6', 'u7'])
    // The first follows nothing that went; the rest still follow one another.
    expect(entries(carried).map((entry) => entry.parentUuid)).toEqual([null, 'u5', 'u6'])
    // The conversation itself is whole.
    expect(entries(lines)[5].parentUuid).toBe('u4')
  })

  test('without the oldest tool results, keeping each call answered, when that is too much', () => {
    const { lines, say, result } = conversation()
    say('go')
    for (let index = 0; index < 4; index++) result(40 * KB)
    const carried = linesToCarry(lines, limit(100 * KB))
    expect(size(carried)).toBeLessThan(100 * KB)
    expect(carried).toHaveLength(5)
    const results = entries(carried).slice(1)
    expect(results.every((entry) => !('toolUseResult' in entry))).toBe(true)
    const left = results.map((entry) => entry.message.content[0])
    expect(left.every((block) => block.tool_use_id === 'x')).toBe(true)
    expect(left.map((block) => block.content.length > KB)).toEqual([false, false, true, true])
  })

  test('from the last summary even when it fits, once it is long', () => {
    const { lines, say, result, summary } = conversation()
    say('old')
    for (let index = 0; index < 6; index++) result(200 * KB)
    summary([])
    say('new')
    const carried = linesToCarry(lines, 64 * KB * KB)
    expect(carried).toHaveLength(2)
    expect(entries(carried)[0].subtype).toBe('compact_boundary')
  })

  test('from a message of the person’s, when what was said is itself too much', () => {
    const { lines, say, reply } = conversation()
    say('first')
    reply('a'.repeat(80 * KB))
    say('second')
    reply('b'.repeat(80 * KB))
    const carried = linesToCarry(lines, limit(100 * KB))
    expect(carried.map((line) => line.uuid)).toEqual(['u2', 'u3'])
    expect(entries(carried)[0].parentUuid).toBeNull()
  })
})
