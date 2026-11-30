import { describe, expect, test } from 'bun:test'

import type { TranscriptLine } from '@open-pencil/threads/protocol'

import { displayLines } from '@/app/threads/live/display'

let next = 0
function line(
  type: TranscriptLine['type'],
  content: unknown,
  extra: Partial<TranscriptLine> = {}
): TranscriptLine {
  next += 1
  return {
    uuid: `u${next}`,
    cli: 'claude',
    type,
    ts: '2026-11-20T00:00:00.000Z',
    raw: JSON.stringify({ type, message: { role: type, content } }),
    runId: 'r_00000001',
    ...extra
  }
}

describe('a thread transcript as the window shows it', () => {
  test('shows a person, then one reply per run with its text and its tool calls and their results', () => {
    const shown = displayLines(
      [
        line('user', 'Make it blue', {
          author: 'sskyt',
          attachments: { text: 'Make it blue', layers: ['1:2', '9:9'] }
        }),
        line('assistant', [{ type: 'text', text: 'On it.' }]),
        line('assistant', [
          {
            type: 'tool_use',
            id: 'call-1',
            name: 'mcp__openpencil__set_fill',
            input: { id: '1:2' }
          }
        ]),
        line('user', [{ type: 'tool_result', tool_use_id: 'call-1', content: 'ok' }]),
        line('assistant', [{ type: 'text', text: 'Done.' }])
      ],
      'designer',
      { layerName: (id) => (id === '1:2' ? 'Button' : undefined) }
    )
    expect(shown.map((entry) => entry.role)).toEqual(['user', 'assistant'])
    expect(shown[0]?.layers).toEqual([{ id: '1:2', name: 'Button' }])
    expect(shown[1]?.text).toBe('On it.\n\nDone.')
    expect(shown[1]?.tools?.map((tool) => [tool.name, tool.status, tool.output])).toEqual([
      ['set_fill', 'ok', 'ok']
    ])
  })

  test('starts a new reply for the next run', () => {
    const shown = displayLines(
      [
        line('user', 'one', { author: 'sskyt' }),
        line('assistant', [{ type: 'text', text: 'first' }], { runId: 'r_00000001' }),
        line('user', 'two', { author: 'sskyt', runId: 'r_00000002' }),
        line('assistant', [{ type: 'text', text: 'second' }], { runId: 'r_00000002' })
      ],
      'designer'
    )
    expect(shown.map((entry) => entry.text)).toEqual(['one', 'first', 'two', 'second'])
  })

  test('marks a failed tool call', () => {
    const shown = displayLines(
      [
        line('user', 'go', { author: 'sskyt' }),
        line('assistant', [{ type: 'tool_use', id: 'c', name: 'Read', input: {} }]),
        line('user', [{ type: 'tool_result', tool_use_id: 'c', content: 'nope', is_error: true }])
      ],
      'designer'
    )
    expect(shown[1]?.tools?.[0]?.status).toBe('error')
  })

  test("words a model fallback the Companion noted, by the models' names", () => {
    const shown = displayLines(
      [
        line('system', [], {
          raw: '{"type":"system"}',
          notice: { kind: 'modelFallback', from: 'claude-opus-9', to: 'claude-opus-5-5' }
        })
      ],
      'designer',
      { modelLabel: (id) => (id === 'claude-opus-5-5' ? 'Opus 5.5' : id) }
    )
    expect(shown).toEqual([
      { role: 'system', author: '', text: 'claude-opus-9 が使えないため Opus 5.5 で実行' }
    ])
  })

  test('shows what a person attached: images, files and the comments they pointed to', () => {
    const shown = displayLines(
      [
        line('user', 'See these', {
          author: 'sskyt',
          attachments: {
            text: 'See these',
            images: [{ sha256: 'a'.repeat(64), mediaType: 'image/png' }],
            files: [
              { name: 'notes.md', sha256: 'b'.repeat(64), mediaType: 'text/markdown', bytes: 9 }
            ],
            comments: ['c1', 'gone']
          }
        })
      ],
      'designer',
      {
        imageURL: () => 'blob:image',
        comment: (id) => (id === 'c1' ? { id, author: 'mika', text: 'Low contrast' } : undefined)
      }
    )
    expect(shown[0]?.attachments).toEqual([
      { name: 'image-1', kind: 'image', url: 'blob:image' },
      { name: 'notes.md', kind: 'file' }
    ])
    expect(shown[0]?.comments).toEqual([{ id: 'c1', author: 'mika', text: 'Low contrast' }])
  })
})

describe('how long ago a thread moved', () => {
  test('reads as the lists write it, so they can order by it', async () => {
    const { ageLabel } = await import('@/app/threads/live/session')
    expect(ageLabel(10_000)).toBe('たった今')
    expect(ageLabel(5 * 60_000)).toBe('5 分前')
    expect(ageLabel(3 * 3_600_000)).toBe('3 時間前')
    expect(ageLabel(30 * 3_600_000)).toBe('昨日')
    expect(ageLabel(80 * 3_600_000)).toBe('3 日前')
  })
})

describe('the design restored to a version (06 §2.4)', () => {
  test('shows each restore where it happened, after the thread began, and not before it', () => {
    const at = (minute: number) => `2026-11-20T00:${String(minute).padStart(2, '0')}:00.000Z`
    const restore = (minute: number, versionName: string) => ({
      versionId: `v${minute}`,
      versionName,
      by: 'mika',
      at: at(minute)
    })
    const shown = displayLines(
      [
        line('user', 'one', { author: 'sskyt', ts: at(10) }),
        line('assistant', [{ type: 'text', text: 'first' }], { ts: at(11) }),
        line('user', 'two', { author: 'sskyt', ts: at(30), runId: 'r_00000002' }),
        line('assistant', [{ type: 'text', text: 'second' }], { ts: at(31), runId: 'r_00000002' })
      ],
      'designer',
      { restores: [restore(5, '前'), restore(20, 'ヒーロー案 B'), restore(40, '最後')] }
    )
    expect(shown.map((entry) => entry.text)).toEqual([
      'one',
      'first',
      expect.stringMatching(/^デザインを版『ヒーロー案 B』に戻しました\(mika · /),
      'two',
      'second',
      expect.stringMatching(/^デザインを版『最後』に戻しました/)
    ])
    expect(shown[2]?.role).toBe('system')
  })
})

describe('a thread handed over to another agent', () => {
  test('says so where it happened, and each reply keeps the agent that gave it', () => {
    const shown = displayLines(
      [
        line('user', 'Make it blue', { author: 'sskyt' }),
        line('assistant', [{ type: 'text', text: 'Done.' }]),
        line('system', null, {
          raw: '{"type":"system"}',
          notice: { kind: 'handover', from: 'designer', to: 'critic', by: 'sskyt' }
        }),
        line('user', 'Review it', { author: 'sskyt', runId: 'r_00000002' }),
        line('assistant', [{ type: 'text', text: 'Looks fine.' }], { runId: 'r_00000002' })
      ],
      'critic'
    )
    expect(shown.map((entry) => [entry.role, entry.author, entry.text])).toEqual([
      ['user', 'sskyt', 'Make it blue'],
      ['assistant', 'designer', 'Done.'],
      ['system', '', 'sskyt が担当を designer から critic に替えました'],
      ['user', 'sskyt', 'Review it'],
      ['assistant', 'critic', 'Looks fine.']
    ])
  })
})
