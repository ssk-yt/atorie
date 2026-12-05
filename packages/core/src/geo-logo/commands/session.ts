import type { GeoConstruction, GeoPosition, GeoShape } from '@open-pencil/scene-graph/geo-logo'

import type { Guide } from '#core/geo-logo/intersect'
import { resolve, type Resolved } from '#core/geo-logo/resolve'

/** A command that cannot run, with the reason the agent reads. */
export class CommandError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CommandError'
  }
}

export function fail(message: string): never {
  throw new CommandError(message)
}

const NUMBER = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/

/** A finite number as written, or null. */
export function numberOf(text: string): number | null {
  if (!NUMBER.test(text)) return null
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

/** `x,y`, or null when the text is not one. */
export function xy(text: string): GeoPosition | null {
  const parts = text.split(',')
  if (parts.length !== 2) return null
  const x = numberOf(parts[0])
  const y = numberOf(parts[1])
  return x === null || y === null ? null : [x, y]
}

const ID = /^[\p{L}\p{N}_]+$/u

/**
 * A construction being changed by commands, resolved again whenever it is asked for after a
 * change, as the prototype's `Doc` re-resolves after every save.
 */
export class Session {
  private resolved: Resolved | null = null

  constructor(readonly doc: GeoConstruction) {}

  get res(): Resolved {
    this.resolved ??= resolve(this.doc)
    return this.resolved
  }

  /** Call after every change to the construction. */
  changed(): void {
    this.resolved = null
  }

  ids(): Set<string> {
    return new Set([
      ...Object.keys(this.doc.guides),
      ...Object.keys(this.doc.points),
      ...this.doc.shapes.map((s) => s.id)
    ])
  }

  /** `id`, when nothing has it yet and it is a valid name. */
  fresh(id: string): string {
    if (this.ids().has(id)) fail(`${id} already exists (use \`set\` to change it or \`rm\` first)`)
    if (!ID.test(id) || id.length > 64)
      fail(`bad id '${id}': use letters, digits, underscore (at most 64)`)
    return id
  }

  shape(id: string): GeoShape | undefined {
    return this.doc.shapes.find((s) => s.id === id)
  }

  /** The concrete circle or line a guide resolves to. */
  guide(id: string): Guide {
    if (!Object.hasOwn(this.doc.guides, id)) fail(`no guide named ${id}`)
    const g = Object.hasOwn(this.res.guides, id) ? this.res.guides[id] : undefined
    if (!g)
      fail(
        `guide ${id} is unresolved: ` +
          this.res.problems.filter((p) => p.includes(`guide ${id}:`)).join('; ')
      )
    return g
  }

  /** A position: `x,y`, a resolved point's ID, or `C@DEG`, the point on circle C at that angle. */
  coord(text: string): GeoPosition {
    const c = xy(text)
    if (c) return c
    const at = text.indexOf('@')
    if (at !== -1) {
      const gid = text.slice(0, at)
      const g = this.guide(gid)
      if (g.type !== 'circle') fail(`${gid} is not a circle, so '${text}' has no meaning`)
      const deg = numberOf(text.slice(at + 1))
      if (deg === null) fail(`bad angle in '${text}'`)
      const t = (deg * Math.PI) / 180
      return [g.c[0] + g.r * Math.cos(t), g.c[1] + g.r * Math.sin(t)]
    }
    const p = Object.hasOwn(this.res.points, text) ? this.res.points[text] : undefined
    if (p) return [p[0], p[1]]
    return fail(`'${text}' is not a position (x,y, a resolved point ID, or CIRCLE@DEG)`)
  }
}
