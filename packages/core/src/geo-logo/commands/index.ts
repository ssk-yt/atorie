import * as v from 'valibot'

import { geoConstructionSchema, type GeoConstruction } from '@open-pencil/scene-graph/geo-logo'

import { ack, move, order, rm, set } from './edit'
import { circle, circle3, fillet, line, offset, point, tangent } from './guides'
import { parseArgs, splitWords, type Args, type CommandSpec } from './parse'
import { CommandError, Session } from './session'
import { copy, rect, shape } from './shapes'

/*
 * `geo_apply`'s command language (fork, docs/03 §1.6), the prototype's `lg batch`: one command
 * per line, applied in order to the construction as it stands after the lines before, all or
 * nothing.
 */

interface Command extends CommandSpec {
  run: (s: Session, a: Args) => string
}

const one = (name: string, type?: 'number' | 'integer') => ({ name, count: 'one' as const, type })
const near = { near: { arity: 1 } } as const
const op = { op: { arity: 1, choices: ['add', 'cut'] } } as const

export const COMMANDS: Readonly<Record<string, Command>> = {
  circle: {
    usage: 'circle ID POS R | circle ID POS --through POS',
    positionals: [one('id'), one('centre'), { name: 'r', count: 'optional', type: 'number' }],
    flags: { through: { arity: 1 } },
    run: circle
  },
  circle3: {
    usage: 'circle3 ID POS POS POS',
    positionals: [one('id'), one('a'), one('b'), one('c')],
    run: circle3
  },
  line: {
    usage: 'line ID POS POS | line ID POS --angle DEG',
    positionals: [one('id'), one('a'), { name: 'b', count: 'optional' }],
    flags: { angle: { arity: 1, type: 'number' } },
    run: line
  },
  offset: {
    usage: 'offset ID G D',
    positionals: [one('id'), one('g'), one('d', 'number')],
    run: offset
  },
  fillet: {
    usage: 'fillet ID G1 G2 R --near x,y',
    positionals: [one('id'), one('g1'), one('g2'), one('r', 'number')],
    flags: near,
    run: fillet
  },
  tangent: {
    usage: 'tangent ID A B --near x,y',
    positionals: [one('id'), one('g1'), one('g2')],
    flags: near,
    run: tangent
  },
  point: {
    usage: 'point ID G1 G2 --near x,y | point ID G --near x,y | point ID x,y',
    positionals: [one('id'), one('g1'), { name: 'g2', count: 'optional' }],
    flags: near,
    run: point
  },
  shape: {
    usage:
      'shape ID --path "P1 g1:cw P2 g2 P3 - ..." [--op add|cut] | shape ID --circle G [--op add|cut]',
    positionals: [one('id')],
    flags: { path: { arity: 1 }, circle: { arity: 1 }, ...op },
    run: shape
  },
  rect: {
    usage: 'rect ID POS POS [--radius R] [--op add|cut]',
    positionals: [one('id'), one('a'), one('b')],
    flags: { radius: { arity: 1, type: 'number' }, ...op },
    run: rect
  },
  copy: {
    usage:
      'copy SHAPE... --mirror LINE | --rotate POS DEG [--times N] | --translate DX,DY [--times N] [--suffix S]',
    positionals: [{ name: 'shapes', count: 'some' }],
    flags: {
      mirror: { arity: 1 },
      rotate: { arity: 2 },
      translate: { arity: 1 },
      times: { arity: 1, type: 'integer' },
      suffix: { arity: 1 }
    },
    run: copy
  },
  set: {
    usage: 'set ID key=value ...',
    positionals: [one('id'), { name: 'kv', count: 'some' }],
    run: set
  },
  move: {
    usage: 'move DX,DY ID... | move DX,DY --all',
    positionals: [one('delta'), { name: 'ids', count: 'any' }],
    flags: { all: { arity: 0 } },
    run: move
  },
  rm: { usage: 'rm ID...', positionals: [{ name: 'ids', count: 'some' }], run: rm },
  order: { usage: 'order ID...', positionals: [{ name: 'ids', count: 'some' }], run: order },
  ack: {
    usage: 'ack x,y [NOTE]',
    positionals: [one('at'), { name: 'note', count: 'any' }],
    run: ack
  }
}

/** Each command line, numbered from 1, with comments and blank lines left out. */
export function commandLines(text: string): AppliedLine[] {
  const out: AppliedLine[] = []
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const content = raw.split('#')[0].trim()
    if (content) out.push({ line: index + 1, text: content })
  }
  return out
}

export interface AppliedLine {
  line: number
  text: string
}

/** The first line that could not run, and why; line 0 when the whole result was refused. */
export interface CommandFailure {
  ok: false
  error: string
  line: number
  command: string
}

export type ApplyResult =
  | { ok: true; construction: GeoConstruction; results: AppliedLine[] }
  | CommandFailure

/** Each line run in order by `run` with its name and words, until one cannot run. */
export function runLines(
  text: string,
  run: (name: string, words: string[]) => string
): { ok: true; results: AppliedLine[] } | CommandFailure {
  const results: AppliedLine[] = []
  for (const { line, text: command } of commandLines(text)) {
    try {
      const [name, ...words] = splitWords(command)
      results.push({ line, text: run(name, words) })
    } catch (error) {
      if (!(error instanceof CommandError)) throw error
      return { ok: false, error: error.message, line, command }
    }
  }
  return { ok: true, results }
}

/**
 * Every command applied to a copy of `construction`, which is returned only when all of them
 * succeed and the result is a valid construction; otherwise the first failing line and why.
 */
export function applyCommands(construction: GeoConstruction, text: string): ApplyResult {
  const session = new Session(structuredClone(construction))
  const ran = runLines(text, (name, words) => {
    const spec = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
    if (!spec)
      throw new CommandError(
        `unknown command ${name}; commands: ${Object.keys(COMMANDS).join(', ')}` +
          (name === 'show' || name === 'intersections' ? ` (${name} is geo_query's)` : '')
      )
    return spec.run(session, parseArgs(name, spec, words))
  })
  if (!ran.ok) return ran
  const checked = v.safeParse(geoConstructionSchema, session.doc)
  if (!checked.success)
    return {
      ok: false,
      error: `the construction would not be valid: ${v.summarize(checked.issues)}`,
      line: 0,
      command: ''
    }
  return { ok: true, construction: checked.output, results: ran.results }
}

export { CommandError, Session } from './session'
export { splitWords, parseArgs } from './parse'
