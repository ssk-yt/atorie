import { expect, test } from 'bun:test'

import { FakeRelay, ticket } from '#headless-tests/harness'
import { joinRelayRoom, type RelayRoomOptions } from '#headless/relay'
import { agentClientID } from '#headless/room'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import { RELAY_CLOSE } from '@open-pencil/cloud/contract'

function join(relay: FakeRelay, options: Partial<RelayRoomOptions> = {}) {
  const ydoc = new Y.Doc()
  const ends: string[] = []
  const room = joinRelayRoom({
    ydoc,
    awareness: new Awareness(ydoc),
    ticket: ticket(),
    nextTicket: async () => ticket(),
    onEnded: (reason) => void ends.push(reason),
    createSocket: relay.createSocket,
    reconnectDelayMs: () => 1,
    ...options
  })
  return { ydoc, room, ends }
}

test('holds what the room holds, and sends what it writes before it says so', async () => {
  const relay = new FakeRelay()
  relay.room.getMap('m').set('before', 1)
  const { ydoc, room } = join(relay)
  await room.current(1000)
  expect(ydoc.getMap('m').get('before')).toBe(1)

  ydoc.getMap('m').set('mine', 2)
  await room.current(1000)
  expect(relay.room.getMap('m').get('mine')).toBe(2)
  await room.leave()
})

test('connects again after a dropped connection, and catches both sides up', async () => {
  const relay = new FakeRelay()
  const { ydoc, room } = join(relay)
  await room.current(1000)
  relay.closeAll(1006)
  relay.room.getMap('m').set('missed', 1)
  await Bun.sleep(0)
  ydoc.getMap('m').set('offline', 2)
  await room.current(1000)
  expect(ydoc.getMap('m').get('missed')).toBe(1)
  await room.current(1000)
  expect(relay.room.getMap('m').get('offline')).toBe(2)
  await room.leave()
})

test('gives up a socket that stays open but no longer answers', async () => {
  const relay = new FakeRelay()
  const { ydoc, room } = join(relay)
  await room.current(1000)
  relay.silent = true
  relay.room.getMap('m').set('while asleep', 1)
  await room.current(1000)
  expect(ydoc.getMap('m').get('while asleep')).toBe(1)
  await room.leave()
})

test('ends when the document was restored, or its rights changed', async () => {
  const relay = new FakeRelay()
  const restored = join(relay)
  await restored.room.current(1000)
  relay.closeAll(RELAY_CLOSE.restored)
  await Bun.sleep(1)
  expect(restored.ends).toHaveLength(1)
  await expect(restored.room.current(1000)).rejects.toThrow('restored')

  const changed = join(relay, { nextTicket: async () => ticket({ permission: 'view' }) })
  await changed.room.current(1000)
  relay.closeAll(RELAY_CLOSE.expired)
  await Bun.sleep(20)
  expect(changed.ends).toHaveLength(1)
})

test('says the Cloud is not answering rather than waiting on', async () => {
  const relay = new FakeRelay()
  const { room } = join(relay, {
    createSocket: () => new FakeRelay().createSocket(),
    ticket: ticket()
  })
  await room.current(1000)
  await room.leave()
  const deaf = join(relay, {
    createSocket: () => {
      const socket = relay.createSocket()
      relay.silent = true
      return socket
    }
  })
  await expect(deaf.room.current(20)).rejects.toThrow('not answering')
  await Bun.sleep(30)
  await deaf.room.leave()
})

test("draws a client number above a tab's, so a tab is elected to save", () => {
  for (let i = 0; i < 50; i++) {
    const id = agentClientID()
    expect(id).toBeGreaterThanOrEqual(0xfff00000)
    expect(id).toBeLessThanOrEqual(0xffffffff)
  }
})
