import type {
  GeoConstruction,
  GeoGuide,
  GeoPoint,
  GeoShape,
  GeoTransform
} from '@open-pencil/scene-graph/geo-logo'

import {
  COMMANDS,
  CommandError,
  parseArgs,
  runLines,
  Session,
  type AppliedLine,
  type CommandFailure
} from './commands'
import type { CommandSpec } from './commands/parse'
import { num, str } from './commands/parse'
import { formatG, formatPosition } from './format'
import { MEET, filletCentres, intersect, tangentLines, type Guide } from './intersect'

/* `geo_query` (fork, docs/03 §1.6): read-only questions about a construction. */

const QUERIES: Readonly<
  Record<string, CommandSpec & { run: (s: Session, words: string[]) => string }>
> = {
  show: { usage: 'show', positionals: [], run: (s) => show(s) },
  intersections: {
    usage: 'intersections G1 G2',
    positionals: [
      { name: 'g1', count: 'one' },
      { name: 'g2', count: 'one' }
    ],
    run: (s, words) => {
      const a = parseArgs('intersections', QUERIES.intersections, words)
      const { points, gap } = intersect(s.guide(str(a, 'g1') ?? ''), s.guide(str(a, 'g2') ?? ''))
      if (points.length === 0) return 'they never meet (parallel or concentric)'
      if (gap > MEET)
        return `they do not touch: gap ${formatG(gap, 4)}, closest approach at ${formatPosition(points[0])}`
      return points.map(formatPosition).join('  ') + (points.length === 1 ? '   (tangent)' : '')
    }
  },
  fillets: {
    usage: 'fillets G1 G2 R',
    positionals: [
      { name: 'g1', count: 'one' },
      { name: 'g2', count: 'one' },
      { name: 'r', count: 'one', type: 'number' }
    ],
    run: (s, words) => {
      const a = parseArgs('fillets', QUERIES.fillets, words)
      const centres = filletCentres(
        s.guide(str(a, 'g1') ?? ''),
        s.guide(str(a, 'g2') ?? ''),
        num(a, 'r') ?? 0
      )
      if (centres.length === 0) return 'no circle of that radius is tangent to both'
      return `${centres.length} solutions, centres: ${centres.map(formatPosition).join(' ')}`
    }
  },
  tangents: {
    usage: 'tangents A B',
    positionals: [
      { name: 'g1', count: 'one' },
      { name: 'g2', count: 'one' }
    ],
    run: (s, words) => {
      const a = parseArgs('tangents', QUERIES.tangents, words)
      const ends = [str(a, 'g1') ?? '', str(a, 'g2') ?? ''].map((ref) => {
        if (Object.hasOwn(s.res.points, ref) && !Object.hasOwn(s.doc.guides, ref))
          return { c: s.res.points[ref], r: 0 }
        const g = s.guide(ref)
        if (g.type !== 'circle')
          throw new CommandError(`${ref} is neither a circle guide nor a point ID`)
        return { c: g.c, r: g.r }
      })
      const lines = tangentLines(ends[0].c, ends[0].r, ends[1].c, ends[1].r)
      if (lines.length === 0) return 'they have no common tangent'
      return lines
        .map(
          ([t1, t2], i) => `${i + 1}: touches at ${formatPosition(t1)} and ${formatPosition(t2)}`
        )
        .join('\n')
    }
  }
}

function guideSource(raw: GeoGuide): string {
  switch (raw.type) {
    case 'offset':
      return `  [offset ${formatG(raw.d)} from ${raw.g}]`
    case 'fillet':
      return `  [fillet of ${raw.g1} and ${raw.g2}]`
    case 'tangent':
      return `  [tangent to ${raw.g1} and ${raw.g2}]`
    case 'xf':
      return `  [${raw.xf.kind} of ${raw.src}]`
    default:
      return ''
  }
}

function guideLine(id: string, raw: GeoGuide, g: Guide | undefined): string {
  const how = guideSource(raw)
  if (!g) return `  guide ${id}: UNRESOLVED${how}`
  if (g.type === 'circle')
    return `  circle ${id}: centre ${formatPosition(g.c)} r=${formatG(g.r, 4)}${how}`
  const angle = (Math.atan2(g.q[1] - g.p[1], g.q[0] - g.p[0]) * 180) / Math.PI
  return `  line ${id}: through ${formatPosition(g.p)} and ${formatPosition(g.q)} (angle ${angle.toFixed(1)})${how}`
}

function pointSource(p: GeoPoint): string {
  if ('at' in p) return 'free'
  if ('on' in p) return `on ${p.on}`
  if ('xf' in p) return `${p.xf.kind} of ${p.src}`
  return `${p.a} x ${p.b}`
}

function transformLine(xf: GeoTransform): string {
  if (xf.kind === 'mirror') return `mirrored about ${xf.about}`
  if (xf.kind === 'rotate') return `rotated ${formatG(xf.deg)} deg`
  return `moved by ${formatG(xf.d[0])},${formatG(xf.d[1])}`
}

function shapeLine(shape: GeoShape): string {
  if ('copy' in shape)
    return `  shape ${shape.id} (${shape.op}): live copy of ${shape.copy.of}, ${transformLine(shape.copy.xf)}`
  if ('circle' in shape) return `  shape ${shape.id} (${shape.op}): disc ${shape.circle}`
  const edges = shape.path.map(([p, g, d]) => `${p} ${g ?? '-'}${d ? `:${d}` : ''}`).join(' ')
  return `  shape ${shape.id} (${shape.op}): ${edges}`
}

/** Everything, with resolved coordinates, as the prototype's `show` prints it. */
function show(s: Session): string {
  const { doc, res } = s
  const own = <T>(record: Record<string, T>, id: string) =>
    Object.hasOwn(record, id) ? record[id] : undefined
  return [
    `unit ${formatG(doc.unit)}  field ${doc.field.map((n) => formatG(n)).join(',')}`,
    ...Object.entries(doc.guides).map(([id, raw]) => guideLine(id, raw, own(res.guides, id))),
    ...Object.entries(doc.points).map(([id, p]) => {
      const at = own(res.points, id)
      return `  point ${id}: ${at ? formatPosition(at) : 'UNRESOLVED'}  (${pointSource(p)})`
    }),
    ...doc.shapes.map(shapeLine),
    ...(doc.acks ?? []).map((k) => `  ack ${formatPosition(k.at)} ${k.note}`),
    ...res.problems.map((problem) => `  problem: ${problem}`)
  ].join('\n')
}

export type QueryResult = { ok: true; results: AppliedLine[] } | CommandFailure

/** Each query line answered, or the first that cannot be. */
export function queryConstruction(construction: GeoConstruction, text: string): QueryResult {
  const session = new Session(structuredClone(construction))
  return runLines(text, (name, words) => {
    const query = Object.hasOwn(QUERIES, name) ? QUERIES[name] : undefined
    if (!query)
      throw new CommandError(
        `unknown query ${name}; queries: ${Object.keys(QUERIES).join(', ')}` +
          (Object.hasOwn(COMMANDS, name)
            ? ` (${name} changes the construction: use geo_apply)`
            : '')
      )
    if (name === 'show' && words.length > 0) throw new CommandError('usage: show')
    return query.run(session, words)
  })
}
