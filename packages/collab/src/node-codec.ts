import { cloneDeep, isEqual, isPlainObject, omit, omitBy } from 'es-toolkit'
import * as v from 'valibot'

import type { Fill, GeometryPath, SceneNode, SourceMetadata } from '@open-pencil/scene-graph'
import {
  deserializeInstanceOverrideState,
  serializeInstanceOverrideState
} from '@open-pencil/scene-graph/instances/overrides'
import { createDefaultSourceMetadata } from '@open-pencil/scene-graph/node-defaults'
import { fillSchema } from '@open-pencil/scene-graph/paints'
import {
  matrixSchema,
  vectorSchema,
  type Matrix,
  type Vector
} from '@open-pencil/scene-graph/primitives'

import { writeRecord, type YFields } from './records'
import { ROOM_FIELD_DEFAULTS } from './room-defaults'
import { ORDER_KEY_FIELD, PAGE_FIELD, PARENTS_FIELD } from './shared-tree/fields'

const DERIVED_NODE_FIELDS = new Set<keyof SceneNode>(['textPicture'])
/**
 * The layer tree syncs as parent entries, order keys and pages (`shared-tree/fields.ts`), so a
 * layer's own fields leave out its place in the tree, and decoding skips the tree's fields.
 */
const TREE_FIELDS = new Set<string>([
  'parentId',
  'childIds',
  PARENTS_FIELD,
  ORDER_KEY_FIELD,
  PAGE_FIELD
])
type YjsNodeLike = {
  entries(): IterableIterator<[string, unknown]>
  has(key: string): boolean
}

/**
 * A layer's own ID, which its key in the room already says. Apps from before light layers wrote it
 * with every other field, so a map without it is a light layer's: the fields it leaves out are
 * `ROOM_FIELD_DEFAULTS`. In a map that has it, a field left out is one its writer did not know.
 */
const FULL_LAYER_FIELD = 'id'
const TEXT_SHAPES_FIELD = 'derivedTextGlyphs'
/** What a glyph's position, size, and field names take beside its outline. */
const GLYPH_FIELD_BYTES = 100
/** The text's shapes again, as its `.fig` had them, which saving makes from the ones above. */
const RAW_TEXT_SHAPES = 'derivedTextData'

function isLightLayer(ynode: Pick<YjsNodeLike, 'has'>): boolean {
  return !ynode.has(FULL_LAYER_FIELD)
}

/**
 * A layer's fields as a shared document can hold them. Yjs stores plain JSON, so the instance
 * overrides, kept in maps, are written as their serialized entries; written as maps they arrived
 * as empty objects, and the other peers lost every override.
 */
export function encodeNodeForYjs(node: SceneNode): Record<string, unknown> {
  return encodeNodeFields(node, Object.keys(node))
}

/** `encodeNodeForYjs` for some of a layer's fields, leaving out those a room never holds. */
export function encodeNodeFields(node: SceneNode, keys: Iterable<string>): Record<string, unknown> {
  const encoded: Record<string, unknown> = {}
  for (const key of keys) {
    if (DERIVED_NODE_FIELDS.has(key as keyof SceneNode) || TREE_FIELDS.has(key)) continue
    const value: unknown = Reflect.get(node, key)
    if (key === 'instanceOverrides') {
      encoded[key] = serializeInstanceOverrideState(node.instanceOverrides)
      continue
    }
    // eslint-disable-next-line unicorn/prefer-structured-clone -- copies a byte array view's own bytes, not its whole buffer.
    encoded[key] = cloneDeep(value)
  }
  return encoded
}

/**
 * The document node's plugin data is shared entry by entry beside the layers
 * (`document/sync.ts`), so the document node's own map leaves it out.
 */
export const DOCUMENT_NODE_FIELDS: readonly (keyof SceneNode)[] = ['pluginData']

export function syncEncodedNodeToYMap(
  node: SceneNode,
  ynode: YFields,
  {
    omitted = [],
    shapesInFile = false,
    reshaped = false
  }: {
    omitted?: readonly (keyof SceneNode)[]
    /**
     * Whether a text's shapes are those of the document's file, which everyone in the room opened.
     * Unless the room holds the text's shapes already, they are left for each to take from there.
     */
    shapesInFile?: boolean
    /** Whether the text's shapes changed since its file was read, which leaves the file's behind. */
    reshaped?: boolean
  } = {}
): void {
  for (const key of DERIVED_NODE_FIELDS) {
    if (ynode.has(key)) ynode.delete(key)
  }
  let fields = omit(encodeNodeForYjs(node), omitted)
  if (node.derivedTextGlyphs?.length) {
    if (shapesInFile && !ynode.has(TEXT_SHAPES_FIELD)) {
      fields = { ...omit(fields, [TEXT_SHAPES_FIELD]), source: withoutTextShapes(node.source) }
    } else if (
      reshaped ||
      (ynode.has(TEXT_SHAPES_FIELD) && !holdsFileShapes(ynode.get('source')))
    ) {
      // The file's copy describes the text as it was; saving makes the file's shapes from these.
      fields = { ...fields, source: withoutTextShapes(node.source) }
    }
  }
  if (isLightLayer(ynode)) {
    // Once written, a field stays: it says so when its value goes back to the default.
    fields = omitBy(
      fields,
      (value, key) =>
        key === FULL_LAYER_FIELD ||
        (!ynode.has(key) &&
          Object.hasOwn(ROOM_FIELD_DEFAULTS, key) &&
          isEqual(value, ROOM_FIELD_DEFAULTS[key]))
    )
  }
  // The tree's fields live beside the layer's own, so fields the layer lacks are left alone.
  writeRecord(ynode, fields, { drop: false })
}

function holdsFileShapes(source: unknown): boolean {
  if (!isPlainObject(source)) return false
  const { fig } = source as Partial<SourceMetadata>
  return fig?.rawNodeFields !== undefined && RAW_TEXT_SHAPES in fig.rawNodeFields
}

function withoutTextShapes(source: SourceMetadata): SourceMetadata {
  const { rawNodeFields } = source.fig
  if (!(RAW_TEXT_SHAPES in rawNodeFields)) return source
  return {
    ...source,
    fig: { ...source.fig, rawNodeFields: omit(rawNodeFields, [RAW_TEXT_SHAPES]) }
  }
}

/**
 * `source` as a room holds it, with the shapes `node` has from the document's file when the room
 * leaves them there.
 */
export function withFileTextShapes(
  source: SourceMetadata,
  ynode: Pick<YjsNodeLike, 'has'>,
  node: SceneNode
): SourceMetadata {
  const shapes: unknown = node.source.fig.rawNodeFields[RAW_TEXT_SHAPES]
  if (ynode.has(TEXT_SHAPES_FIELD) || shapes === undefined) return source
  const rawNodeFields = { ...source.fig.rawNodeFields, [RAW_TEXT_SHAPES]: shapes }
  return { ...source, fig: { ...source.fig, rawNodeFields } }
}

/** About how many bytes a layer's text shapes take in a room, both copies of them. */
export function textShapeBytes(node: SceneNode): number {
  const copies = RAW_TEXT_SHAPES in node.source.fig.rawNodeFields ? 2 : 1
  let bytes = 0
  for (const glyph of node.derivedTextGlyphs ?? []) {
    bytes += glyph.commandsBlob.byteLength + GLYPH_FIELD_BYTES
  }
  return bytes * copies
}

/**
 * A layer's fields as a peer's graph takes them. The room's byte arrays, such as a geometry path's
 * commands, are views into the whole update they arrived in, and `structuredClone` copies a view's
 * whole buffer, the update again for every path, so values are copied with `cloneDeep`, which
 * copies a view's own bytes.
 */
export function decodeNodeFromYjs(ynode: YjsNodeLike): Partial<SceneNode> {
  const props: Record<string, unknown> = {}
  for (const [key, value] of ynode.entries()) {
    if (DERIVED_NODE_FIELDS.has(key as keyof SceneNode) || TREE_FIELDS.has(key)) continue
    // eslint-disable-next-line unicorn/prefer-structured-clone -- copies a byte array view's own bytes, not its whole buffer.
    props[key] = cloneDeep(value)
  }

  if (isLightLayer(ynode) && ynode.has('type')) {
    for (const [key, value] of Object.entries(ROOM_FIELD_DEFAULTS)) {
      if (!ynode.has(key)) props[key] = structuredClone(value)
    }
  }

  return { ...normalizeFields(props), source: normalizeSourceMetadata(props.source) }
}

/**
 * Some of a layer's fields as a peer's graph takes them, with no value made up for a field the
 * room leaves out. `source` is left to the caller, as its edited fields are shared one by one.
 */
export function decodeNodeFields(fields: Iterable<[string, unknown]>): Partial<SceneNode> {
  const props: Record<string, unknown> = {}
  for (const [key, value] of fields) {
    if (DERIVED_NODE_FIELDS.has(key as keyof SceneNode) || TREE_FIELDS.has(key)) continue
    // eslint-disable-next-line unicorn/prefer-structured-clone -- copies a byte array view's own bytes, not its whole buffer.
    props[key] = cloneDeep(value)
  }
  return normalizeFields(props)
}

/** Brings decoded fields to the shapes the graph holds them in. */
function normalizeFields(props: Record<string, unknown>): Partial<SceneNode> {
  // Rooms written before overrides were serialized hold an empty object, which reads as none.
  if ('instanceOverrides' in props) {
    props.instanceOverrides = deserializeInstanceOverrideState(props.instanceOverrides)
  }
  if ('fillGeometry' in props) props.fillGeometry = normalizeGeometryPaths(props.fillGeometry)
  if ('strokeGeometry' in props) props.strokeGeometry = normalizeGeometryPaths(props.strokeGeometry)
  if ('vectorNetwork' in props) props.vectorNetwork = normalizeRegionFills(props.vectorNetwork)
  props.textPicture = null
  return props
}

export function normalizeSourceMetadata(source: unknown): SourceMetadata {
  const defaults = createDefaultSourceMetadata()
  if (!isPlainObject(source)) return defaults

  const fig = isPlainObject(source.fig) ? source.fig : {}
  return {
    format: source.format === 'fig' ? 'fig' : null,
    id: stringOrNull(source.id),
    orderKey: stringOrNull(source.orderKey),
    editedFields: stringArray(source.editedFields),
    fig: {
      rawSize: normalizeVector(fig.rawSize),
      rawTransform: normalizeMatrix(fig.rawTransform),
      // eslint-disable-next-line unicorn/prefer-structured-clone -- copies a byte array view's own bytes, not its whole buffer.
      rawNodeFields: isPlainObject(fig.rawNodeFields) ? cloneDeep(fig.rawNodeFields) : {},
      layout: isPlainObject(fig.layout)
        ? // eslint-disable-next-line unicorn/prefer-structured-clone -- copies a byte array view's own bytes, not its whole buffer.
          (cloneDeep(fig.layout) as SourceMetadata['fig']['layout'])
        : null,
      symbolOverrides: arrayOrEmpty(fig.symbolOverrides),
      componentPropAssignments: arrayOrEmpty(fig.componentPropAssignments),
      derivedSymbolData: arrayOrEmpty(fig.derivedSymbolData),
      derivedSymbolDataLayoutVersion: numberOrNull(fig.derivedSymbolDataLayoutVersion),
      uniformScaleFactor: numberOrNull(fig.uniformScaleFactor)
    }
  }
}

function normalizeGeometryPaths(value: unknown): GeometryPath[] {
  if (!Array.isArray(value)) return []
  const paths: GeometryPath[] = []
  for (const item of value) {
    if (!isPlainObject(item) || !(item.commandsBlob instanceof Uint8Array)) continue
    paths.push({
      windingRule: item.windingRule === 'EVENODD' ? 'EVENODD' : 'NONZERO',
      commandsBlob: new Uint8Array(item.commandsBlob)
    })
  }
  return paths
}

/**
 * A remote network's region paints, keeping only the ones that are valid fills. Paints that are
 * not a list are none of the region's own, so it draws the layer's rather than nothing.
 */
function normalizeRegionFills(value: unknown): unknown {
  if (!isPlainObject(value) || !Array.isArray(value.regions)) return value
  return {
    ...value,
    regions: value.regions.map((region: unknown) => {
      if (!isPlainObject(region) || !('fills' in region)) return region
      if (!Array.isArray(region.fills)) return omit(region, ['fills'])
      return { ...region, fills: normalizeFills(region.fills) }
    })
  }
}

function normalizeFills(value: unknown): Fill[] {
  return Array.isArray(value) ? value.filter((fill): fill is Fill => v.is(fillSchema, fill)) : []
}

function normalizeVector(value: unknown): Vector | null {
  const result = v.safeParse(vectorSchema, value)
  return result.success ? result.output : null
}

function normalizeMatrix(value: unknown): Matrix | null {
  const result = v.safeParse(matrixSchema, value)
  return result.success ? result.output : null
}

function arrayOrEmpty(value: unknown): unknown[] {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- copies a byte array view's own bytes, not its whole buffer.
  return Array.isArray(value) ? cloneDeep(value) : []
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
