import { describe, expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'
import type { ThreadRecord } from '@open-pencil/threads/protocol'

import { withThreadPage } from '@/app/automation/bridge/handlers'
import { threadPageFor } from '@/app/threads/live/documents'
import { threadPageRefusal } from '@/app/threads/live/relay'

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

describe('start_thread names the page the new thread works on (fork)', () => {
  function pages() {
    const graph = new SceneGraph()
    const first = graph.getPages()[0]
    const second = graph.addPage('Page 2')
    const box = graph.createNode('RECTANGLE', second.id, { name: 'Box' })
    return { graph, first, second, box }
  }

  test('a page of the document, with its anchors on it, is taken', () => {
    const { graph, second, box } = pages()
    expect(threadPageRefusal(graph, second.id, [box.id])).toBeNull()
    expect(threadPageRefusal(graph, second.id, [])).toBeNull()
  })

  test('a page the document does not have is refused, naming the pages there are', () => {
    const { graph, box } = pages()
    expect(threadPageRefusal(graph, box.id, [])).toContain('Page 2 (')
    expect(threadPageRefusal(graph, 'nowhere', [])).toStartWith('There is no page "nowhere"')
  })

  test('anchors on another page are refused', () => {
    const { graph, first, box } = pages()
    expect(threadPageRefusal(graph, first.id, [box.id])).toContain(
      `Layers ${box.id} are not on page`
    )
  })
})

describe('every thread works on a page of its own (fork)', () => {
  function record(fields: Partial<ThreadRecord> = {}): ThreadRecord {
    return {
      id: 't_0123456789abcdef',
      agent: 'agent-designer',
      agentName: 'designer',
      anchors: [],
      title: 'Thread',
      state: 'complete',
      origin: { kind: 'user', by: 'someone' },
      cli: 'claude',
      settings: {},
      sessions: {},
      createdBy: 'someone',
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
      ...fields
    }
  }

  function pages() {
    const graph = new SceneGraph()
    const first = graph.getPages()[0]
    const second = graph.addPage('Page 2')
    const box = graph.createNode('RECTANGLE', second.id, { name: 'Box' })
    return { graph, first, second, box }
  }

  test('a thread keeps its page, whatever page is shown', () => {
    const { graph, first, second } = pages()
    expect(threadPageFor(record({ page: second.id }), graph, first.id)).toBe(second.id)
  })

  test('a thread without a page takes its first anchor’s page, else the page shown', () => {
    const { graph, first, second, box } = pages()
    expect(threadPageFor(record({ anchors: ['gone', box.id] }), graph, first.id)).toBe(second.id)
    expect(threadPageFor(record(), graph, first.id)).toBe(first.id)
  })

  test('a thread whose page was deleted is given another', () => {
    const { graph, first, second } = pages()
    graph.deleteNode(second.id)
    expect(threadPageFor(record({ page: second.id }), graph, first.id)).toBe(first.id)
  })
})
