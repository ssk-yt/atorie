import { expect, test } from 'bun:test'

import type { CloudDocument } from '#headless/document'
import { APP_ONLY_TOOLS, createDocuments, createHeadlessMCPServer } from '#headless/server'
import { InMemoryTransport } from '@modelcontextprotocol/server'

import { CloudAPIError, type CloudAPIClient } from '@open-pencil/cloud/client'

const cloud = {} as CloudAPIClient

function fakeDocument(id: string, log: string[], storedOnly = false) {
  let ended: string | null = null
  let saved = false
  const document = {
    id,
    permission: 'edit',
    name: () => id,
    currentPageId: () => '0:1',
    pages: () => [],
    ended: () => ended,
    storedOnly,
    outdated: async () => saved,
    takeRenderer: () => void log.push(`draw ${id}`),
    call: async (def: { name: string }) => {
      await Bun.sleep(1)
      log.push(`${def.name} ${id}`)
      return { result: id, pageId: '0:1' }
    },
    close: async () => void log.push(`close ${id}`)
  } as Partial<Record<keyof CloudDocument, unknown>> as CloudDocument
  return { document, end: () => (ended = 'restored'), save: () => (saved = true) }
}

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

function setup({ large = false } = {}) {
  const log: string[] = []
  /** Whether each opening was told to leave the room alone. */
  const asked: boolean[] = []
  const made: ReturnType<typeof fakeDocument>[] = []
  const documents = createDocuments({
    account: { client: async () => cloud, forget: async () => void log.push('forget') },
    server: 'https://atorie.example',
    agentName: () => 'agent',
    open: async ({ documentId, storedOnly = large }) => {
      asked.push(storedOnly)
      const fake = fakeDocument(documentId === A ? 'A' : 'B', log, storedOnly)
      made.push(fake)
      return fake.document
    }
  })
  const call = (name: string, document_id?: string) =>
    documents.sendRPC({ command: 'tool', args: { name, document_id } })
  return { log, made, asked, documents, call }
}

test('works on the document last opened unless a call names another', async () => {
  const { log, documents, call } = setup()
  await expect(call('get_node')).rejects.toThrow('open_document')
  await documents.open(A)
  await documents.open(B)
  log.length = 0
  await Promise.all([call('get_node'), call('get_node', A), call('get_jsx')])
  // In the order they came, the renderer handed over between documents.
  expect(log).toEqual(['get_node B', 'draw A', 'get_node A', 'get_jsx A'])
  await documents.close()
  expect(log.slice(-2).toSorted()).toEqual(['close A', 'close B'])
})

test('opens a document again whose room ended', async () => {
  const { made, documents, call } = setup()
  await documents.open(A)
  made[0].end()
  await call('get_node')
  expect(made).toHaveLength(2)
  await documents.close()
})

test('opens a document read from its stored file again once it was saved, without its room', async () => {
  const { made, asked, documents, call } = setup({ large: true })
  await documents.open(A)
  await call('get_node')
  expect(made).toHaveLength(1)
  made[0].save()
  await call('get_node')
  expect(made).toHaveLength(2)
  expect(asked).toEqual([true, true])
  await documents.close()
})

test('signs in again once when the sign-in is refused', async () => {
  const log: string[] = []
  let refused = true
  const documents = createDocuments({
    account: { client: async () => cloud, forget: async () => void log.push('forget') },
    server: 'https://atorie.example',
    agentName: () => 'agent',
    open: async () => {
      if (refused) {
        refused = false
        throw new CloudAPIError('no', 401)
      }
      return fakeDocument('A', log).document
    }
  })
  expect(await documents.open(A)).toMatchObject({ name: 'A' })
  expect(log).toEqual(['forget'])
  await documents.close()
})

test('offers the design tools and none that need the app', async () => {
  const { mcp, close } = createHeadlessMCPServer({
    account: { client: async () => cloud, forget: async () => undefined },
    server: 'https://atorie.example',
    version: '1',
    root: null
  })
  const [client, server] = InMemoryTransport.createLinkedPair()
  const answers = new Map<unknown, (result: { tools: { name: string }[] }) => void>()
  client.onmessage = (message) => {
    if ('result' in message) answers.get(message.id)?.(message.result as never)
  }
  await client.start()
  await mcp.connect(server)
  const ask = (id: number, method: string, params: Record<string, unknown>) => {
    const { promise, resolve } = Promise.withResolvers<{ tools: { name: string }[] }>()
    answers.set(id, resolve)
    void client.send({ jsonrpc: '2.0', id, method, params })
    return promise
  }
  await ask(1, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' }
  })
  const names = (await ask(2, 'tools/list', {})).tools.map((tool) => tool.name)
  expect(names).toContain('open_document')
  expect(names).toContain('find_documents')
  expect(names).toContain('render')
  expect(names).toContain('export_image')
  expect(names.filter((name) => name !== 'open_document' && APP_ONLY_TOOLS.includes(name))).toEqual(
    []
  )
  await close()
  await mcp.close()
})
