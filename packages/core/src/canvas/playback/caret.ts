import type { SceneNode } from '@open-pencil/scene-graph'
import { textVerticalOffset } from '@open-pencil/scene-graph/text'
import { resolveNodeTextDirection } from '@open-pencil/scene-graph/text/direction'

import type { SkiaRenderer } from '#core/canvas/renderer/skia'

import type { CaretOf } from './gestures'

/** About how tall a line of text is, in font sizes. */
const LINE = 1.21

/** The caret before anything is typed, or where the text cannot be laid out yet. */
function emptyCaret(node: SceneNode): ReturnType<CaretOf> {
  const share = { LEFT: 0, JUSTIFIED: 0, CENTER: 0.5, RIGHT: 1 }[node.textAlignHorizontal]
  const height = node.fontSize * LINE
  const top = textVerticalOffset(node, height)
  return { x: node.width * share, y0: top, y1: top + height }
}

/** Where the caret stands in `node` before its character `index`, as `r` lays its text out. */
export function textCaret(r: SkiaRenderer, node: SceneNode, index: number): ReturnType<CaretOf> {
  if (node.text === '' || !r.fontsLoaded) return emptyCaret(node)
  const layout = r.buildParagraph(node)
  try {
    const caret = layout.getCaretRect(index, resolveNodeTextDirection(node) === 'RTL')
    if (!caret) return emptyCaret(node)
    const top = textVerticalOffset(node, layout.getHeight())
    return { x: caret.x, y0: top + caret.top, y1: top + caret.bottom }
  } finally {
    layout.delete()
  }
}
