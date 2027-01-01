import {
  islesOf,
  isleTyped,
  onIsleMap,
  openIsle,
  opacityFromBuffer,
  type Editor
} from '@open-pencil/core'
import { generatedFrameText } from '@open-pencil/scene-graph/generated'
import { randomHex } from '@open-pencil/std/random'

import type { useEditorCommands } from '#vue/editor/commands'

type EditorCommands = ReturnType<typeof useEditorCommands>

/** Digits typed within this long of each other set one opacity: 5 then 0 is 50%, not 0%. */
const OPACITY_TYPING_WINDOW_MS = 800
/** Digits typed within this long of each other name one isle: 1 then 2 is the twelfth. */
const ISLE_TYPING_WINDOW_MS = 700

export interface EditorKeyActionsOptions {
  editor: Editor
  runCommand: EditorCommands['runCommand']
}

/** What the editor's keys do beyond running one command: Delete, Enter, Escape, Shift+A, digits. */
export function createEditorKeyActions({ editor, runCommand }: EditorKeyActionsOptions) {
  function hasNodeEditSelection() {
    return (
      editor.state.nodeEditState &&
      (editor.state.nodeEditState.selectedVertexIndices.size > 0 ||
        editor.state.nodeEditState.selectedSegmentIndices.size > 0 ||
        editor.state.nodeEditState.selectedHandles.size > 0)
    )
  }

  function smartDelete(altKey: boolean) {
    if (hasNodeEditSelection()) {
      if (altKey) editor.nodeEditBreakAtVertex()
      else editor.nodeEditDeleteSelected()
      return
    }
    runCommand('selection.delete')
  }

  function confirmOrEditSelection() {
    if (editor.state.nodeEditState) {
      editor.exitNodeEditMode(true)
      return
    }
    if (editor.state.penState) {
      editor.penCommit(false)
      return
    }
    const node = editor.getSelectedNode()
    if (node?.type === 'SECTION' && onIsleMap(editor.state)) {
      editor.state.isleId = node.id
      return
    }
    // Figma opens a selected vector's path, as a double-click does.
    if (node?.type === 'VECTOR') {
      editor.enterNodeEditMode(node.id)
      return
    }
    // A sticky note opens its body and a connector its label, all of it selected, keeping the
    // note or connector selected.
    const text = (node && generatedFrameText(editor.graph, node)) ?? node
    if (text?.type === 'TEXT') {
      requestAnimationFrame(() => {
        editor.startTextEditing(text.id)
        editor.textEditor?.selectAll()
        editor.requestRender()
      })
      return
    }
    runCommand('selection.selectChildren')
  }

  function escapeOrDeselect() {
    if (editor.leaveCanvasView()) return
    if (editor.state.rotationPreview) {
      editor.setRotationPreview(null)
      return
    }
    // Esc leaves the eyedropper without touching the selection or a waiting color picker.
    if (editor.state.activeTool === 'EYEDROPPER') {
      editor.setTool('SELECT')
      return
    }
    if (editor.state.nodeEditState) {
      editor.exitNodeEditMode(true)
      return
    }
    if (editor.state.pencilState) {
      editor.pencilCancel()
      return
    }
    // Figma keeps the path drawn so far; a lone point has nothing to keep.
    if (editor.state.penState) {
      if (editor.state.penState.vertices.length >= 2) editor.penCommit(false)
      else editor.penCancel()
      return
    }
    if (
      openIsle(editor.state) &&
      editor.state.selectedIds.size === 0 &&
      editor.state.activeTool === 'SELECT'
    ) {
      editor.state.isleId = null
      return
    }
    // Figma's Escape clears the selection at any depth; Shift+Enter is the way up a level.
    editor.exitContainers()
    editor.clearSelection()
    editor.setTool('SELECT')
  }

  function toggleAutoLayout() {
    const node = editor.getSelectedNode()
    if (node?.type === 'FRAME' && editor.getSelectedNodes().length === 1) {
      editor.setLayoutMode(node.id, node.layoutMode === 'NONE' ? 'VERTICAL' : 'NONE')
    } else if (editor.getSelectedNodes().length > 0) {
      runCommand('selection.wrapInAutoLayout')
    }
  }

  let opacityBuffer = ''
  let opacitySelectionKey = ''
  let opacityCoalesceKey = ''
  let opacityResetTimer: ReturnType<typeof setTimeout> | undefined

  function resetOpacityBuffer() {
    opacityBuffer = ''
    opacitySelectionKey = ''
    opacityCoalesceKey = ''
    clearTimeout(opacityResetTimer)
  }

  let isleBuffer = ''
  let isleBefore: string | null = null
  let isleTypedAt = 0

  /** Jumps at the first digit, and on from there when a second one makes a longer number. */
  function isleDigit(digit: string) {
    const now = performance.now()
    if (now - isleTypedAt > ISLE_TYPING_WINDOW_MS) isleBuffer = ''
    isleTypedAt = now
    const isle = isleTyped(islesOf(editor.graph, editor.state.currentPageId), isleBuffer + digit)
    const longer = isleBuffer !== '' && isle?.key === isleBuffer + digit
    // The isle the first digit opened was only on the way, so the way back is from before it.
    if (longer) editor.state.isleId = isleBefore
    else isleBefore = openIsle(editor.state)
    isleBuffer = longer ? isleBuffer + digit : digit
    if (isle) editor.state.isleId = isle.id
  }

  function opacityDigit(digit: string) {
    if (editor.state.isles && (onIsleMap(editor.state) || editor.state.selectedIds.size === 0)) {
      isleDigit(digit)
      return
    }
    if (editor.state.selectedIds.size === 0) return
    const selectionKey = [...editor.state.selectedIds].sort().join('\0')
    if (selectionKey !== opacitySelectionKey) resetOpacityBuffer()
    if (!opacityBuffer) {
      opacitySelectionKey = selectionKey
      opacityCoalesceKey = randomHex()
    }
    opacityBuffer += digit
    if (opacityBuffer.length > 3) opacityBuffer = opacityBuffer.slice(-3)
    editor.setOpacity(opacityFromBuffer(opacityBuffer), opacityCoalesceKey)
    clearTimeout(opacityResetTimer)
    opacityResetTimer = setTimeout(resetOpacityBuffer, OPACITY_TYPING_WINDOW_MS)
  }

  return {
    smartDelete,
    confirmOrEditSelection,
    escapeOrDeselect,
    toggleAutoLayout,
    opacityDigit
  }
}
