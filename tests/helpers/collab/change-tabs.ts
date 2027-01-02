import { isEqual, union } from 'es-toolkit'
import * as Y from 'yjs'

import { bindChangeRoom, type ChangeRoomBinding } from '@open-pencil/collab'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { initCodec } from '@open-pencil/kiwi/fig/codec'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { getNodeOrThrow } from '@open-pencil/test-support/assert'

import { collabEditor, followRoomPages } from '@/app/collab/editor'
import { createEditorStore, type EditorStore } from '@/app/editor/session'

/** A document as a save writes it. */
export async function savedFile(graph: SceneGraph): Promise<ArrayBuffer> {
  await initCodec()
  return (await exportFigFile(graph)).slice().buffer as ArrayBuffer
}

export type ChangeTab = {
  store: EditorStore
  graph: SceneGraph
  ydoc: Y.Doc
  sync: ChangeRoomBinding
  /** Whether it exchanges updates with the room now. */
  readonly online: boolean
  /** How often the room told this tab it dropped edits the tab never had. */
  behind: number
  /** Stops exchanging updates with the room, as a lost connection does; `connect` catches up. */
  disconnect: () => void
  connect: () => void
  close: () => void
}

/**
 * Tabs in one room that holds only what changed since a stored file, each opened from the file it
 * is given. The room outlives its tabs, as the relay's does.
 */
export function changeRoom() {
  const server = new Y.Doc()
  const tabs: ChangeTab[] = []

  async function open(file: ArrayBuffer, { connected = true } = {}): Promise<ChangeTab> {
    const store = createEditorStore(await parseFigFile(file.slice(0)))
    const editor = collabEditor(store)
    const ydoc = new Y.Doc()
    const meta = ydoc.getMap<unknown>('meta')
    const sync = bindChangeRoom({
      editor,
      ydoc,
      meta,
      onApplied: followRoomPages(store),
      onBehind: () => {
        tab.behind++
      }
    })
    const follow = () => void sync.follow()
    meta.observe(follow)
    let online = false
    const up = (update: Uint8Array, origin: unknown) => {
      if (origin !== server) Y.applyUpdate(server, update, ydoc)
    }
    const down = (update: Uint8Array, origin: unknown) => {
      if (origin !== ydoc) Y.applyUpdate(ydoc, update, server)
    }
    const tab: ChangeTab = {
      store,
      graph: store.graph,
      ydoc,
      sync,
      get online() {
        return online
      },
      behind: 0,
      connect() {
        if (online) return
        online = true
        const lacks = Y.encodeStateVector(ydoc)
        const mine = Y.encodeStateAsUpdate(ydoc, Y.encodeStateVector(server))
        ydoc.on('update', up)
        server.on('update', down)
        Y.applyUpdate(server, mine, ydoc)
        Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(server, lacks), server)
      },
      disconnect() {
        if (!online) return
        online = false
        ydoc.off('update', up)
        server.off('update', down)
      },
      close() {
        if (ydoc.isDestroyed) return
        tab.disconnect()
        sync.dispose()
        store.preparationController.dispose()
        ydoc.destroy()
      }
    }
    tabs.push(tab)
    if (connected) tab.connect()
    return tab
  }

  return {
    server,
    open,
    /** How many bytes the room holds. */
    bytes: () => Y.encodeStateAsUpdate(server).byteLength,
    close() {
      for (const tab of tabs) tab.close()
      server.destroy()
    }
  }
}

/** Runs `run` with a room it closes after. */
export async function withChangeRoom(run: (room: ReturnType<typeof changeRoom>) => Promise<void>) {
  const room = changeRoom()
  try {
    await run(room)
  } finally {
    room.close()
  }
}

/** What a tab has of the room, as its save takes it just before it writes the file. */
export const stateOf = (tab: ChangeTab) => Y.encodeStateVector(tab.ydoc)

/** Lets the edits just made reach everyone. */
export async function settle() {
  for (let turn = 0; turn < 4; turn++) await Promise.resolve()
}

/** What a person sees of a layer, which saving and opening a file again leaves as it was. */
const SEEN_FIELDS = [
  'name',
  'type',
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'opacity',
  'visible',
  'fills',
  'strokes',
  'text',
  'fontSize'
] as const satisfies readonly (keyof SceneNode)[]
/** Fields each tab makes for itself. */
const LOCAL_FIELDS = new Set<string>([
  'textPicture',
  'derivedLayout',
  'parentId',
  'childIds',
  'source'
])

/**
 * Where two documents differ, a line each: every field of every layer, by the layer's place and
 * id, and the fields a save writes as edited. With `seen`, only what a person sees, as for a
 * document read from another file, which numbers and fills in some things its own way.
 */
export function differences(left: SceneGraph, right: SceneGraph, { seen = false } = {}): string[] {
  const found: string[] = []
  const compare = (a: SceneNode, b: SceneNode, path: string) => {
    const keys = seen
      ? SEEN_FIELDS
      : union(Object.keys(a), Object.keys(b)).filter((key) => !LOCAL_FIELDS.has(key))
    for (const key of keys) {
      const [was, is]: unknown[] = [Reflect.get(a, key), Reflect.get(b, key)]
      if (!isEqual(was, is)) {
        found.push(`${path} ${key}: ${JSON.stringify(was)} / ${JSON.stringify(is)}`.slice(0, 240))
      }
    }
    const children = [left.getChildren(a.id), right.getChildren(b.id)] as const
    const names = children.map((layers) => layers.map((layer) => layer.name).join(','))
    if (names[0] !== names[1]) {
      found.push(`${path} holds ${names.join(' / ')}`)
      return
    }
    children[0].forEach((child, index) => {
      compare(child, children[1][index], `${path}/${child.name}`)
    })
  }
  compare(getNodeOrThrow(left, left.rootId), getNodeOrThrow(right, right.rootId), '')
  return found
}
