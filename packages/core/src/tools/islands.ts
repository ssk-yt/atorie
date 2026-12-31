import * as v from 'valibot'

import type { SceneGraph } from '@open-pencil/scene-graph'
import { errorMessage } from '@open-pencil/std/errors'

import { isleLinksOf, islesOf } from '#core/editor/isles'
import { graphOf } from '#core/figma-api/graph'
import { defineTool } from '#core/tools/schema'

import { createIslandEditor } from './islands/edit'
import { topLevelBoxes } from './islands/place'
import { islandOperationSchema } from './islands/schema'

/*
 * Islands (fork, docs/08 §3.6): a page's top-level sections, which a person may open one at a
 * time. Code calls them isles, since a preview's live controls are its islands. Agents reach every
 * layer whatever isle it is in; these tools only sort layers into isles and lay the isles out.
 */

/** Layers named per isle before the rest are only counted. */
const LISTED_LAYERS = 30
const MAX_OPERATIONS = 50

function describeIslands(graph: SceneGraph, pageId: string) {
  const isles = islesOf(graph, pageId)
  const links = isleLinksOf(graph, pageId)
  const layer = (id: string) => {
    const node = graph.getNode(id)
    return node
      ? [{ id, name: node.name, type: node.type, width: node.width, height: node.height }]
      : []
  }
  const held = new Set(isles.map(({ id }) => id))
  const loose = topLevelBoxes(graph, pageId).filter(({ id }) => !held.has(id))
  return {
    islands: isles.map(({ id, name, key, bounds }) => {
      const layers = graph.getNode(id)?.childIds ?? []
      return {
        id,
        name,
        key,
        ...bounds,
        links: links
          .filter((link) => link.from === id)
          .map(({ to, label }) => (label ? { to, label } : { to })),
        layers: layers.slice(0, LISTED_LAYERS).flatMap(layer),
        more_layers: Math.max(0, layers.length - LISTED_LAYERS) || undefined
      }
    }),
    ungrouped: loose.slice(0, LISTED_LAYERS).flatMap(({ id }) => layer(id)),
    more_ungrouped: Math.max(0, loose.length - LISTED_LAYERS) || undefined
  }
}

export const listIslands = defineTool({
  name: 'list_islands',
  description:
    'List the islands of the current page: its top-level sections, which a person can open one at ' +
    'a time. Gives each one’s key, place, size, links, and top layers, and the layers in none.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({}),
  execute: (figma) => describeIslands(graphOf(figma), figma.currentPageId)
})

export const editIslands = defineTool({
  name: 'edit_islands',
  description:
    'Sort the current page’s layers into islands and lay the islands out, in one undo step. ' +
    'Operations run in order; if one fails nothing changes. Islands grow to hold their layers and ' +
    'whatever stands in the way moves aside, so give no coordinates unless asked to. Link an ' +
    'island to the ones that hold its parts, not to the next screen.',
  execution: { kind: 'sync', mutation: 'document' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    operations: v.pipe(v.array(islandOperationSchema), v.minLength(1), v.maxLength(MAX_OPERATIONS))
  }),
  execute: (figma, { operations }) => {
    const graph = graphOf(figma)
    const pageId = figma.currentPageId
    const editor = createIslandEditor(graph, pageId, () => figma.createSection().id)
    for (const [index, operation] of operations.entries()) {
      try {
        editor.run(operation)
      } catch (error) {
        // Thrown rather than answered, so what the operations before it did is taken back.
        throw new Error(`Operation ${index + 1} (${operation.op}): ${errorMessage(error)}`, {
          cause: error
        })
      }
    }
    editor.finish()
    return describeIslands(graph, pageId)
  }
})
