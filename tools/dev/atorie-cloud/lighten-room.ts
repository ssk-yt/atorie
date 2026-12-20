/**
 * Makes a room's stored document light (fork, docs/07 §9.1): every layer leaves out the fields that
 * are at the room's defaults, and what deleted layers held goes; that they were deleted stays, so an
 * older file does not bring them back. Everything else is copied as it stands.
 */
import { isEqual } from 'es-toolkit'
import * as Y from 'yjs'

import { ROOM_FIELD_DEFAULTS } from '@open-pencil/collab'

/** The room's map of layers. */
const NODES = 'nodes'

/** Fields layers made from code could hold as unset, which rooms left out and every reader takes as `AUTO`. */
const UNSET_AS_DEFAULT = new Set(['layoutDirection', 'textDirection'])

function copyValue(value: unknown): unknown {
  if (value instanceof Y.Map) {
    const copy = new Y.Map<unknown>()
    for (const [key, inner] of value.entries()) copy.set(key, copyValue(inner))
    return copy
  }
  if (value instanceof Y.AbstractType) throw new Error('A room holds only maps and plain values')
  return structuredClone(value)
}

function copyLightLayer(layer: Y.Map<unknown>): Y.Map<unknown> {
  const copy = new Y.Map<unknown>()
  // Light already, or lacking a field, which its writer did not know and must not become a default.
  const full =
    layer.has('id') &&
    layer.has('type') &&
    Object.keys(ROOM_FIELD_DEFAULTS).every((key) => layer.has(key) || UNSET_AS_DEFAULT.has(key))
  for (const [key, value] of layer.entries()) {
    if (full && key === 'id') continue
    const standard = Object.hasOwn(ROOM_FIELD_DEFAULTS, key)
    if (full && standard && isEqual(value, ROOM_FIELD_DEFAULTS[key])) continue
    copy.set(key, copyValue(value))
  }
  return copy
}

export function lightenRoom(update: Uint8Array): Uint8Array {
  const from = new Y.Doc()
  const to = new Y.Doc()
  Y.applyUpdate(from, update)
  to.transact(() => {
    for (const name of from.share.keys()) {
      const target = to.getMap<unknown>(name)
      for (const [key, value] of from.getMap<unknown>(name).entries()) {
        const layer = name === NODES && value instanceof Y.Map
        target.set(key, layer ? copyLightLayer(value) : copyValue(value))
      }
      if (name !== NODES) continue
      for (const id of from.getMap(NODES)._map.keys()) {
        if (target.has(id)) continue
        target.set(id, null)
        target.delete(id)
      }
    }
  })
  const light = Y.encodeStateAsUpdate(to)
  from.destroy()
  to.destroy()
  return light
}
