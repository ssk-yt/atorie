import * as Y from 'yjs'

import type { SceneGraph } from '@open-pencil/scene-graph'

import { syncEncodedNodeToYMap } from './node-codec'
import type { YNodes } from './shared-tree/fields'

/**
 * Past this a document starts a room of changes rather than one of all its layers, which the relay
 * holds 20 MiB of: the rest is for what people do in it.
 */
const LAYERS_ROOM_BYTES = 10 * 1024 * 1024
/** How many layers an estimate writes out; encoding every one takes seconds for a large document. */
const SAMPLED_LAYERS = 400
/** What a layer's place among the others takes beside its fields. */
const PLACE_BYTES = 150

/**
 * About how many bytes a room of every layer `graph` has takes, from a sample of them spread over
 * the document. Images and most text shapes stay out of such a room, and so out of this.
 */
function estimateLayersRoomBytes(graph: SceneGraph): number {
  const nodes = [...graph.getAllNodes()]
  const step = Math.max(1, Math.floor(nodes.length / SAMPLED_LAYERS))
  const ydoc = new Y.Doc()
  const sample: YNodes = ydoc.getMap('nodes')
  let sampled = 0
  ydoc.transact(() => {
    for (let index = 0; index < nodes.length; index += step) {
      const node = nodes[index]
      const fields: Y.Map<unknown> = new Y.Map()
      sample.set(node.id, fields)
      syncEncodedNodeToYMap(node, fields, { shapesInFile: true })
      sampled++
    }
  })
  const bytes = Y.encodeStateAsUpdate(ydoc).byteLength
  ydoc.destroy()
  return sampled === 0 ? 0 : Math.round((bytes / sampled + PLACE_BYTES) * nodes.length)
}

/** Whether a room of every layer `graph` has loaded would leave too little room for edits. */
export function outgrowsLayersRoom(graph: SceneGraph): boolean {
  return estimateLayersRoomBytes(graph) > LAYERS_ROOM_BYTES
}
