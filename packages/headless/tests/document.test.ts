import { afterEach, expect, test } from 'bun:test'

import { cloudWith, FakeRelay } from '#headless-tests/harness'
import { openCloudDocument } from '#headless/document'

import type { CollaborationTicket } from '@open-pencil/cloud/contract'
import { BUILTIN_IO_FORMATS, IORegistry } from '@open-pencil/core/io'
import { ALL_TOOLS } from '@open-pencil/core/tools'
import { SceneGraph } from '@open-pencil/scene-graph'

const opened: { close: () => Promise<void> }[] = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((document) => document.close()))
})

/** A stored `.fig` of two pages, a frame on each. */
async function storedFile() {
  const graph = new SceneGraph()
  const [first] = graph.getPages()
  const second = graph.addPage('Second')
  for (const page of [first, second])
    graph.createNode('FRAME', page.id, { name: `On ${page.name}`, width: 100, height: 50 })
  const { data } = await new IORegistry(BUILTIN_IO_FORMATS).writeDocument('fig', graph)
  return data as Uint8Array
}

async function peer(
  relay: FakeRelay,
  file: Uint8Array,
  agentName: string,
  options: Partial<CollaborationTicket> = {}
) {
  const document = await openCloudDocument({
    cloud: await cloudWith(file, options),
    documentId: 'doc',
    agentName,
    createSocket: relay.createSocket
  })
  opened.push(document)
  return {
    document,
    async tool(name: string, args: Record<string, unknown> = {}, pageId?: string) {
      const def = ALL_TOOLS.find((tool) => tool.name === name)
      if (!def) throw new Error(`no ${name}`)
      document.takeRenderer()
      return (await document.call(def, args, pageId)).result
    }
  }
}

test("reads and edits the room's document, not the stored file's, on every page", async () => {
  const relay = new FakeRelay()
  const file = await storedFile()
  const one = await peer(relay, file, 'one')
  const page = one.document.pages()[1].id
  const made = (await one.tool('render', { jsx: '<Frame name="Card" w={80} h={40} />' }, page)) as {
    id: string
  }

  const two = await peer(relay, file, 'two')
  expect(JSON.stringify(await two.tool('get_page_tree', {}, page))).toContain('Card')
  await two.tool('update_node', { id: made.id, name: 'Renamed' })
  const tree = JSON.stringify(await one.tool('get_page_tree', {}, page))
  expect(tree).toContain('Renamed')
  // The layers the file and the room both hold are there once.
  expect(tree.split('On Second')).toHaveLength(2)

  // Undo takes back one's own edit and leaves the other's.
  await one.document.step('undo')
  expect(JSON.stringify(await two.tool('get_page_tree', {}, page))).not.toContain('Card')
})

test('draws the design as an image', async () => {
  const { tool } = await peer(new FakeRelay(), await storedFile(), 'one')
  const made = (await tool('render', {
    jsx: '<Frame w={40} h={40} bg="#ff0000"><Text size={12}>Hi</Text></Frame>'
  })) as { id: string }
  const image = JSON.stringify(await tool('export_image', { ids: [made.id] }))
  expect(image.length).toBeGreaterThan(100)
})

test('leaves edits for a tab to save, and reads but does not edit a view-only document', async () => {
  const relay = new FakeRelay()
  const file = await storedFile()
  const editor = await peer(relay, file, 'one')
  expect(editor.document.unsaved()).toBe(false)
  await editor.tool('render', { jsx: '<Frame name="New" w={10} h={10} />' })
  expect(editor.document.unsaved()).toBe(true)

  const viewer = await peer(relay, file, 'viewer', { permission: 'view' })
  expect(JSON.stringify(await viewer.tool('get_page_tree'))).toContain('New')
  await expect(viewer.tool('render', { jsx: '<Frame w={1} h={1} />' })).rejects.toThrow('only view')
})

test('reads a document too large for its room from the stored file, and does not edit it', async () => {
  const relay = new FakeRelay()
  relay.limit = 200
  let revision = 'r1'
  const document = await openCloudDocument({
    cloud: await cloudWith(await storedFile(), {}, () => revision),
    documentId: 'doc',
    agentName: 'one',
    createSocket: relay.createSocket
  })
  opened.push(document)
  expect(document.ended()).toBeNull()
  expect(document).toMatchObject({ permission: 'view', storedOnly: true })
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const def = ALL_TOOLS.find((tool) => tool.name === name)
    if (!def) throw new Error(`no ${name}`)
    return (await document.call(def, args)).result
  }
  expect(JSON.stringify(await run('get_page_tree'))).toContain('On ')
  await expect(run('render', { jsx: '<Frame w={1} h={1} />' })).rejects.toThrow('too large')
  expect(relay.room.getMap('nodes').size).toBe(0)

  expect(await document.outdated()).toBe(false)
  revision = 'r2'
  expect(await document.outdated()).toBe(true)
})

test('edits a document too large for a room of its layers in a room of its changes', async () => {
  const relay = new FakeRelay()
  relay.limit = 200
  const file = await storedFile()
  const cloud = await cloudWith(file, {}, () => 'r1', relay)
  const open = async (agentName: string) => {
    const document = await openCloudDocument({
      cloud,
      documentId: 'doc',
      agentName,
      createSocket: relay.createSocket
    })
    opened.push(document)
    return async (name: string, args: Record<string, unknown> = {}, page?: string) => {
      const def = ALL_TOOLS.find((tool) => tool.name === name)
      if (!def) throw new Error(`no ${name}`)
      document.takeRenderer()
      return (await document.call(def, args, page)).result
    }
  }
  const one = await open('one')
  expect(opened.at(-1)).toMatchObject({ permission: 'edit', storedOnly: false })
  const made = (await one('render', { jsx: '<Frame name="Card" w={80} h={40} />' })) as {
    id: string
  }

  const two = await open('two')
  expect(JSON.stringify(await two('get_page_tree'))).toContain('Card')
  await two('update_node', { id: made.id, name: 'Renamed' })
  const tree = JSON.stringify(await one('get_page_tree'))
  expect(tree).toContain('Renamed')
  expect(tree).toContain('On ')
  // The room holds the one layer made in it, and none of the file's.
  expect(relay.room.getMap('nodes').size).toBe(0)
  const layers = [...relay.room.getMap('changes').keys()].map((key) => key.split('\n')[0])
  expect(layers).toContain(made.id)
  expect(JSON.stringify(relay.room.getMap('changes').toJSON())).not.toContain('On ')
})

test('opens the file again when it was saved while on its way into a room of changes', async () => {
  const relay = new FakeRelay()
  let asked = 0
  // The first look at the file is older than every later one.
  const revision = () => (asked++ === 0 ? 'r1' : 'r2')
  const document = await openCloudDocument({
    cloud: await cloudWith(await storedFile(), { roomFormat: 'changes' }, revision),
    documentId: 'doc',
    agentName: 'one',
    createSocket: relay.createSocket
  })
  opened.push(document)
  expect(relay.room.getMap('meta').get('revision')).toBe('r2')
})
