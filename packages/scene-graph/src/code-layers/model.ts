import { randomHex } from '@open-pencil/std/random'

import { TRANSPARENT } from '../constants'
import { readPluginData, withPluginData } from '../plugin-data/field'
import { OPEN_PENCIL_PLUGIN_DATA } from '../plugin-data/fields'
import type { Fill, SceneNode } from '../types'
import type { CodeLayer, ParamSpec, ParamsSchema, ParamValue } from './schema'

/** Where a code layer's importmap may load modules from unless it names its own. */
export const DEFAULT_IMPORT_ORIGINS = ['https://esm.sh', 'https://cdn.jsdelivr.net']

/** The code layer `node` is, or undefined for any other layer. */
export function readCodeLayer(node: Pick<SceneNode, 'pluginData'>): CodeLayer | undefined {
  return readPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.codeLayer)
}

export function isCodeLayer(node: Pick<SceneNode, 'pluginData'>): boolean {
  return readCodeLayer(node) !== undefined
}

/** `node`'s plugin data with its code layer set, or removed when `layer` is undefined. */
export function withCodeLayer(
  node: Pick<SceneNode, 'pluginData'>,
  layer: CodeLayer | undefined
): SceneNode['pluginData'] {
  return withPluginData(node.pluginData, OPEN_PENCIL_PLUGIN_DATA.codeLayer, layer)
}

/** The image fill a code layer shows its poster with. */
export function codeLayerPosterPaint(imageHash: string): Fill {
  return {
    type: 'IMAGE',
    color: TRANSPARENT,
    opacity: 1,
    visible: true,
    imageHash,
    imageScaleMode: 'FILL'
  }
}

/** An image name for a poster not taken yet, unique to its layer. */
export function placeholderPosterHash(): string {
  return randomHex(20)
}

/** The CSS variable a parameter reaches the code as. */
export function paramCSSVariable(name: string): string {
  return `--p-${name}`
}

/** Each parameter's default, by name. */
export function defaultParams(schema: ParamsSchema): Record<string, ParamValue> {
  return Object.fromEntries(
    Object.entries(schema.properties).map(([name, spec]) => [name, spec.default])
  )
}

/** The parameters in the order the schema asks for, then the rest as written. */
export function orderedParams(schema: ParamsSchema): [string, ParamSpec][] {
  const order = schema['x-ui']?.order ?? []
  const entries = Object.entries(schema.properties)
  const rank = (name: string) => {
    const index = order.indexOf(name)
    return index === -1 ? order.length : index
  }
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => rank(a.entry[0]) - rank(b.entry[0]) || a.index - b.index)
    .map(({ entry }) => entry)
}

export type ParamCheck = { ok: true; value: ParamValue } | { ok: false; error: string }

type NumberSpec = Extract<ParamSpec, { type: 'number' | 'integer' }>
type StringSpec = Extract<ParamSpec, { type: 'string' }>

function checkNumber(spec: NumberSpec, value: unknown): ParamCheck {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return { ok: false, error: 'Expected a number' }
  if (spec.type === 'integer' && !Number.isInteger(value))
    return { ok: false, error: 'Expected a whole number' }
  if (spec.minimum !== undefined && value < spec.minimum)
    return { ok: false, error: `Below the minimum ${spec.minimum}` }
  if (spec.maximum !== undefined && value > spec.maximum)
    return { ok: false, error: `Above the maximum ${spec.maximum}` }
  return { ok: true, value }
}

/** The longest a color or an easing may be written. */
const FORMAT_LENGTH = { color: 64, easing: 128 } as const

function checkString(spec: StringSpec, value: unknown): ParamCheck {
  if (typeof value !== 'string') return { ok: false, error: 'Expected a string' }
  if ('enum' in spec && !spec.enum.includes(value))
    return { ok: false, error: `Expected one of ${spec.enum.join(', ')}` }
  if ('format' in spec && value.length > FORMAT_LENGTH[spec.format])
    return { ok: false, error: 'Too long' }
  if ('maxLength' in spec && spec.maxLength !== undefined && value.length > spec.maxLength)
    return { ok: false, error: `Longer than ${spec.maxLength}` }
  return { ok: true, value }
}

/** Whether `value` is one `spec` allows: of its type, inside its range, among its choices. */
export function checkParam(spec: ParamSpec, value: unknown): ParamCheck {
  if (spec.type === 'boolean')
    return typeof value === 'boolean'
      ? { ok: true, value }
      : { ok: false, error: 'Expected true or false' }
  return spec.type === 'string' ? checkString(spec, value) : checkNumber(spec, value)
}

export type ParamsPatchResult =
  | { ok: true; params: Record<string, ParamValue> }
  | { ok: false; field: string; error: string }

/** `params` with `patch` applied, or the first field the schema does not allow. */
export function patchParams(
  schema: ParamsSchema,
  params: Record<string, ParamValue>,
  patch: Record<string, unknown>
): ParamsPatchResult {
  const next = { ...params }
  for (const [name, value] of Object.entries(patch)) {
    const spec = schema.properties[name] as ParamSpec | undefined
    if (!spec) return { ok: false, field: name, error: 'No such parameter' }
    const checked = checkParam(spec, value)
    if (!checked.ok) return { ok: false, field: name, error: checked.error }
    next[name] = checked.value
  }
  return { ok: true, params: next }
}

/**
 * `params` fitted to `schema`: values it still allows stay, the rest and new parameters take
 * their defaults, and parameters it no longer has go. For a schema that changed.
 */
export function fitParams(
  schema: ParamsSchema,
  params: Record<string, ParamValue>
): Record<string, ParamValue> {
  return Object.fromEntries(
    Object.entries(schema.properties).map(([name, spec]) => {
      const current = name in params ? params[name] : undefined
      return [name, current !== undefined && checkParam(spec, current).ok ? current : spec.default]
    })
  )
}
