import { expect, test } from 'bun:test'

import { describeHeadlessMCP } from '#headless/describe'
import { createFront } from '#headless/front'

const manifest = {
  initialize: { protocolVersion: '2', serverInfo: { name: 'atorie' } },
  protocolVersions: ['2', '1'],
  tools: [{ name: 'get_node' }, { name: 'render' }]
}
const line = (message: Record<string, unknown>) => JSON.stringify({ jsonrpc: '2.0', ...message })

type Sent = Record<string, unknown>

function setup(idleMs = 60_000) {
  const written: Record<string, unknown>[] = []
  const started: {
    got: Record<string, unknown>[]
    line: (text: string) => void
    exit: () => void
  }[] = []
  const front = createFront({
    manifest,
    disabledTools: ['render'],
    idleMs,
    write: (text) => void written.push(JSON.parse(text)),
    startFull: (on) => {
      const full = { got: new Array<Sent>(), ...on }
      started.push(full)
      return {
        send: (text) => {
          const message = JSON.parse(text)
          full.got.push(message)
          if (message.method === 'initialize') on.line(line({ id: message.id, result: {} }))
        },
        end: on.exit
      }
    }
  })
  return { front, written, started }
}

const hello = line({ id: 0, method: 'initialize', params: { protocolVersion: '1' } })

test('answers what a client asks on starting without the full server', () => {
  const { front, written, started } = setup()
  front.receive(hello)
  front.receive(line({ method: 'notifications/initialized' }))
  front.receive(line({ id: 1, method: 'tools/list' }))
  front.receive(line({ id: 2, method: 'ping' }))
  expect(started).toHaveLength(0)
  expect(written).toMatchObject([
    { id: 0, result: { protocolVersion: '1', serverInfo: { name: 'atorie' } } },
    { id: 1, result: { tools: [{ name: 'get_node' }] } },
    { id: 2, result: {} }
  ])
})

test('introduces the client to the full server before its first call', () => {
  const { front, written, started } = setup()
  front.receive(hello)
  front.receive(line({ id: 3, method: 'tools/call', params: { name: 'get_node' } }))
  expect(started[0].got.map(({ method }) => method)).toEqual([
    'initialize',
    'notifications/initialized',
    'tools/call'
  ])
  started[0].line(line({ id: 3, result: { content: [] } }))
  // The client sees its own answers only.
  expect(written.map(({ id }) => id)).toEqual([0, 3])
})

test('lets an idle full server go, and starts another with the next call', async () => {
  const { front, started } = setup(5)
  front.receive(hello)
  front.receive(line({ id: 1, method: 'tools/call' }))
  await Bun.sleep(20)
  front.receive(line({ id: 2, method: 'tools/call' }))
  // Not while a call waits.
  expect(started).toHaveLength(1)
  started[0].line(line({ id: 1, result: {} }))
  started[0].line(line({ id: 2, result: {} }))
  await Bun.sleep(20)
  front.receive(line({ id: 3, method: 'tools/call' }))
  expect(started).toHaveLength(2)
  await front.close()
})

test('fails the calls of a full server that died, rather than leaving them waiting', () => {
  const { front, written, started } = setup()
  front.receive(hello)
  front.receive(line({ id: 7, method: 'tools/call' }))
  started[0].exit()
  expect(written.at(-1)).toMatchObject({ id: 7, error: { message: expect.any(String) } })
})

test('a build carries what the server says of itself', async () => {
  const described = await describeHeadlessMCP('1')
  expect(described.initialize.serverInfo).toMatchObject({ name: 'atorie', version: '1' })
  expect(described.initialize.instructions).toContain('open_document')
  expect(described.tools.map(({ name }) => name)).toContain('render')
  expect(described.protocolVersions).toContain(described.initialize.protocolVersion)
})
