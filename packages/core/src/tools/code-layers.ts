import * as v from 'valibot'

import type { SceneNode } from '@open-pencil/scene-graph'
import {
  codeLayerPosterPaint,
  DEFAULT_IMPORT_ORIGINS,
  defaultParams,
  fitParams,
  paramsSchemaSchema,
  patchParams,
  readCodeLayer,
  withCodeLayer,
  type CodeLayer,
  type CodeLayerPoster,
  type ParamsSchema
} from '@open-pencil/scene-graph/code-layers'

import { graphOf } from '#core/figma-api/graph'
import { prepareSlotInsertion } from '#core/figma-api/slots'
import {
  defineTool,
  layoutLength,
  nodeNotFound,
  positionInputs,
  toolFailure
} from '#core/tools/schema'

/*
 * Code layers (fork, docs/03 §1.3): a frame whose picture is code that runs in a sandbox, with
 * the values its author exposed as parameters. These tools keep the data; the app runs the code
 * before a create or update is kept, takes the poster the layer shows when stopped, and answers
 * capture_code_layer. Without the app the layer is kept as written, with no poster.
 */

/** The look of a code layer that has no poster yet: the dark of an empty stage. */
const STAGE_FILL = {
  type: 'SOLID' as const,
  color: { r: 0.09, g: 0.09, b: 0.11, a: 1 },
  opacity: 1,
  visible: true
}

const CODE_DESCRIPTION =
  'HTML for the layer: markup, <style>, and <script type="module">, run in a sandboxed frame the size ' +
  'of the layer. The runtime `ofl` is there before your code: read parameters with ' +
  'ofl.onParams((p) => …) or as CSS variables var(--p-<name>), drive script animations with ' +
  'ofl.onFrame((ms) => …), and call ofl.ready() only after ofl.wait() if you load something first. ' +
  'CSS animations and the Web Animations API play, pause, loop, and seek on their own.'

const paramsSchemaArgSchema = v.pipe(
  v.record(v.string(), v.unknown()),
  v.description(
    'JSON Schema of the values a person may tune: { type: "object", properties: { name: spec } }. ' +
      'A spec is { type: "number", minimum, maximum, multipleOf, default, "x-ui": { label, unit: ' +
      '"ms"|"s"|"px"|"%"|"deg" } }, { type: "integer", … }, { type: "boolean", default }, ' +
      '{ type: "string", enum: [...], default }, { type: "string", format: "color", default: "#7c3aed" }, ' +
      'or { type: "string", format: "easing", default: "ease-out" }. Give every one a label.'
  )
)

const paramsArgSchema = v.pipe(
  v.record(v.string(), v.union([v.number(), v.boolean(), v.string()])),
  v.description('Values to start with, by parameter name; the rest take their defaults')
)

/** What the app adds once it has run the code; an agent leaves it out. */
const hostArgSchema = v.optional(
  v.pipe(
    v.strictObject({
      poster_image: v.optional(v.string()),
      poster_at_ms: v.optional(v.number()),
      poster_method: v.optional(v.picklist(['iframe-svg', 'canvas', 'worker', 'external'])),
      thread: v.optional(v.string()),
      run: v.optional(v.string())
    }),
    v.description('Set by the OpenPencil app after it runs the code. Leave it out.')
  )
)

type HostInput = v.InferOutput<typeof hostArgSchema>

const originsArgSchema = v.optional(
  v.pipe(
    v.array(v.pipe(v.string(), v.url())),
    v.maxLength(8),
    v.description(
      'Origins an importmap in the code may load modules from (default https://esm.sh and https://cdn.jsdelivr.net)'
    )
  )
)

function readSchema(input: Record<string, unknown>): ParamsSchema | { error: string } {
  const parsed = v.safeParse(paramsSchemaSchema, input)
  return parsed.success
    ? parsed.output
    : { error: `params_schema is not valid: ${v.summarize(parsed.issues)}` }
}

function posterOf(host: HostInput, now: string): CodeLayerPoster | undefined {
  if (!host?.poster_image) return undefined
  return {
    imageHash: host.poster_image,
    atMs: host.poster_at_ms,
    capturedAt: now,
    method: host.poster_method ?? 'iframe-svg'
  }
}

function originsOf(origins: string[] | undefined): string[] {
  return (origins ?? DEFAULT_IMPORT_ORIGINS).map((origin) => new URL(origin).origin)
}

/** The fields a code layer's node shows: its poster, or the empty stage until there is one. */
function nodeFields(node: Pick<SceneNode, 'pluginData'>, layer: CodeLayer): Partial<SceneNode> {
  return {
    pluginData: withCodeLayer(node, layer),
    fills: [layer.poster ? codeLayerPosterPaint(layer.poster.imageHash) : STAGE_FILL],
    clipsContent: true
  }
}

/** What a code layer tool answers with: the layer, its code left out unless asked for. */
function summary(id: string, name: string, layer: CodeLayer, withCode = false) {
  const { code, ...rest } = layer
  return { id, name, ...rest, ...(withCode ? { code } : {}) }
}

export const createCodeLayer = defineTool({
  name: 'create_code_layer',
  description:
    'Create a code layer: a frame whose picture is HTML, CSS, and JavaScript that runs live on the ' +
    'canvas, such as an animation, with parameters a person tunes without asking you again. It ' +
    'starts stopped, showing a still of its first frame. The code must load and call ofl.ready() ' +
    '(automatic unless it called ofl.wait()) within 3 seconds, or the layer is not made and you get ' +
    'runtime_contract with the reason.',
  execution: { kind: 'sync', mutation: 'document' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    name: v.pipe(v.string(), v.minLength(1), v.maxLength(200), v.description('Layer name')),
    ...positionInputs,
    width: layoutLength('Width in pixels', 1),
    height: layoutLength('Height in pixels', 1),
    parent_id: v.optional(v.pipe(v.string(), v.description('Parent node ID to nest inside'))),
    code: v.pipe(v.string(), v.minLength(1), v.maxLength(200_000), v.description(CODE_DESCRIPTION)),
    params_schema: paramsSchemaArgSchema,
    params: v.optional(paramsArgSchema),
    duration_ms: v.optional(
      v.pipe(v.number(), v.minValue(0), v.description('How long one cycle runs, if it has one'))
    ),
    import_origins: originsArgSchema,
    host: hostArgSchema
  }),
  execute: (figma, args) => {
    const schema = readSchema(args.params_schema)
    if ('error' in schema) return schema
    const patched = patchParams(schema, defaultParams(schema), args.params ?? {})
    if (!patched.ok) return { error: patched.error, field: patched.field }
    const parent = args.parent_id ? figma.getNodeById(args.parent_id) : null
    if (args.parent_id && !parent) return nodeNotFound(args.parent_id)
    if (parent) prepareSlotInsertion(graphOf(figma), parent.id, 'create_code_layer')

    const frame = figma.createFrame()
    frame.name = args.name
    frame.x = args.x
    frame.y = args.y
    frame.resize(args.width, args.height)
    if (parent) parent.appendChild(frame)
    const now = new Date().toISOString()
    const layer: CodeLayer = {
      v: 1,
      runtime: 'iframe',
      code: args.code,
      paramsSchema: schema,
      params: patched.params,
      defaults: defaultParams(schema),
      poster: posterOf(args.host, now),
      importmapOrigins: originsOf(args.import_origins),
      capabilities: ['seek', 'capture'],
      durationMs: args.duration_ms,
      playback: { speed: 1, loop: true, hoverPlay: false, delayMs: 0 },
      generatedBy: args.host?.thread ? { thread: args.host.thread, run: args.host.run } : undefined,
      createdAt: now,
      updatedAt: now
    }
    const graph = graphOf(figma)
    const node = graph.getNode(frame.id)
    if (!node) return toolFailure('The layer could not be created')
    graph.updateNode(frame.id, nodeFields(node, layer))
    return summary(frame.id, frame.name, layer)
  }
})

/** The code layer `id` names, or the error to answer with. */
function codeLayerOf(
  figma: object,
  id: string
): { node: SceneNode; layer: CodeLayer } | { error: string } {
  const node = graphOf(figma).getNode(id)
  if (!node) return nodeNotFound(id)
  const layer = readCodeLayer(node)
  return layer ? { node, layer } : { error: `Node "${id}" is not a code layer` }
}

export const updateCodeLayer = defineTool({
  name: 'update_code_layer',
  description:
    'Change a code layer: its code, its parameters and their schema, or its name. Values a new ' +
    'schema still allows are kept; new parameters take their defaults. New code must meet the same ' +
    '3-second contract as create_code_layer, or nothing changes. Read the current code with ' +
    'get_code_layer first.',
  execution: { kind: 'sync', mutation: 'document' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    id: v.pipe(v.string(), v.description('The code layer’s node ID')),
    name: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(200))),
    code: v.optional(
      v.pipe(v.string(), v.minLength(1), v.maxLength(200_000), v.description(CODE_DESCRIPTION))
    ),
    params_schema: v.optional(paramsSchemaArgSchema),
    params: v.optional(paramsArgSchema),
    duration_ms: v.optional(v.pipe(v.number(), v.minValue(0))),
    import_origins: originsArgSchema,
    host: hostArgSchema
  }),
  execute: (figma, args) => {
    const found = codeLayerOf(figma, args.id)
    if ('error' in found) return found
    const { node, layer } = found
    const schema = args.params_schema ? readSchema(args.params_schema) : layer.paramsSchema
    if ('error' in schema) return schema
    const fitted = fitParams(schema, layer.params)
    const patched = patchParams(schema, fitted, args.params ?? {})
    if (!patched.ok) return { error: patched.error, field: patched.field }
    const now = new Date().toISOString()
    const next: CodeLayer = {
      ...layer,
      code: args.code ?? layer.code,
      paramsSchema: schema,
      params: patched.params,
      defaults: defaultParams(schema),
      poster: posterOf(args.host, now) ?? layer.poster,
      importmapOrigins: args.import_origins
        ? originsOf(args.import_origins)
        : layer.importmapOrigins,
      durationMs: args.duration_ms ?? layer.durationMs,
      updatedAt: now
    }
    const graph = graphOf(figma)
    graph.updateNode(node.id, {
      ...nodeFields(node, next),
      ...(args.name ? { name: args.name } : {})
    })
    return summary(node.id, args.name ?? node.name, next)
  }
})

export const getCodeLayer = defineTool({
  name: 'get_code_layer',
  description:
    'Read a code layer: its code, parameter schema, current values and defaults, and its poster.',
  execution: { kind: 'sync', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({ id: v.pipe(v.string(), v.description('The code layer’s node ID')) }),
  execute: (figma, args) => {
    const found = codeLayerOf(figma, args.id)
    if ('error' in found) return found
    return summary(found.node.id, found.node.name, found.layer, true)
  }
})

export const setCodeLayerParams = defineTool({
  name: 'set_code_layer_params',
  description:
    'Set some of a code layer’s parameter values. A value its schema does not allow changes nothing ' +
    'and answers { error, field }.',
  execution: { kind: 'sync', mutation: 'document' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    id: v.pipe(v.string(), v.description('The code layer’s node ID')),
    patch: v.pipe(
      v.record(v.string(), v.union([v.number(), v.boolean(), v.string()])),
      v.description('Values by parameter name')
    ),
    host: hostArgSchema
  }),
  execute: (figma, args) => {
    const found = codeLayerOf(figma, args.id)
    if ('error' in found) return found
    const { node, layer } = found
    const patched = patchParams(layer.paramsSchema, layer.params, args.patch)
    if (!patched.ok) return { error: patched.error, field: patched.field }
    const now = new Date().toISOString()
    const next: CodeLayer = {
      ...layer,
      params: patched.params,
      poster: posterOf(args.host, now) ?? layer.poster,
      updatedAt: now
    }
    graphOf(figma).updateNode(node.id, nodeFields(node, next))
    return { params: patched.params }
  }
})

export const captureCodeLayer = defineTool({
  name: 'capture_code_layer',
  description:
    'See a code layer as it looks at a moment of its animation, as an image, to check your work.',
  execution: { kind: 'async', mutation: 'none' },
  exposure: { ai: false, webmcp: false },
  input: v.strictObject({
    id: v.pipe(v.string(), v.description('The code layer’s node ID')),
    at_ms: v.optional(
      v.pipe(v.number(), v.minValue(0), v.description('The moment, in ms from the start'))
    )
  }),
  // The app runs the code and answers; nowhere else can.
  execute: () => toolFailure('Capturing a code layer needs the OpenPencil app open.')
})
