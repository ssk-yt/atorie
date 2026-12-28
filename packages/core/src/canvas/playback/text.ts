import type { SceneNode, StyleRun } from '@open-pencil/scene-graph'

const lengthOf = (characters: readonly string[]) => characters.join('').length

/** How many leading characters `a` and `b` share, up to `most`. */
function sharedStart(a: readonly string[], b: readonly string[], most: number): number {
  let count = 0
  while (count < most && a[count] === b[count]) count++
  return count
}

/** The runs of the finished text over its first `head` characters and, moved to `tailAt`, its last. */
function runsWhileTyping(
  runs: readonly StyleRun[],
  head: number,
  tail: { from: number; at: number }
): StyleRun[] {
  return runs.flatMap((run) => {
    const end = run.start + run.length
    const parts: StyleRun[] = []
    if (run.start < head) parts.push({ ...run, length: Math.min(end, head) - run.start })
    if (end > tail.from) {
      const start = Math.max(run.start, tail.from)
      parts.push({ ...run, start: start - tail.from + tail.at, length: end - start })
    }
    return parts
  })
}

/**
 * The text `progress` of the way from `before` to what `node` holds: what both share stays, what
 * went is deleted from its end, and what is new is typed in its place.
 */
export function typedText(
  node: Pick<SceneNode, 'text' | 'styleRuns'>,
  before: string,
  progress: number
): Pick<SceneNode, 'text' | 'styleRuns'> {
  const { text, styleRuns } = typing(node, before, progress)
  return { text, styleRuns }
}

/** The index in the text `typedText` gives where its characters come and go. */
export function typingIndex(
  node: Pick<SceneNode, 'text' | 'styleRuns'>,
  before: string,
  progress: number
): number {
  return typing(node, before, progress).at
}

function typing(node: Pick<SceneNode, 'text' | 'styleRuns'>, before: string, progress: number) {
  // By character, so a surrogate pair is never cut.
  const old = Array.from(before)
  const now = Array.from(node.text)
  const shortest = Math.min(old.length, now.length)
  const start = sharedStart(old, now, shortest)
  const end = sharedStart(old.toReversed(), now.toReversed(), shortest - start)
  const removed = old.slice(start, old.length - end)
  const added = now.slice(start, now.length - end)
  // Deleting goes twice as fast as typing.
  const erase = removed.length / Math.max(1, removed.length + added.length * 2)
  const erasing = progress < erase
  const left = erasing ? removed.slice(0, Math.ceil(removed.length * (1 - progress / erase))) : []
  const typed = erasing
    ? []
    : added.slice(0, Math.floor((added.length * (progress - erase)) / Math.max(1e-6, 1 - erase)))
  const kept = now.slice(0, start)
  const tail = now.slice(now.length - end)
  const head = lengthOf(kept) + lengthOf(typed)
  const tailAt = head + lengthOf(left)
  return {
    at: tailAt,
    text: [...kept, ...left, ...typed, ...tail].join(''),
    styleRuns: runsWhileTyping(node.styleRuns, head, {
      from: node.text.length - lengthOf(tail),
      at: tailAt
    })
  }
}
