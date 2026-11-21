import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// A thread window keeps its place on the canvas: zooming moves it with the canvas, as it moves a
// layer, even when it stands beside nothing (a thread started with nothing selected).
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')

/** Where a screen point is on the canvas, by the editor's own view. */
function onCanvas(x: number, y: number) {
  return editor.page.evaluate(
    ([sx, sy]) => {
      const store = window.openPencil?.getStore?.()
      const rect = document
        .querySelector('[data-test-id="canvas-element"]')
        ?.getBoundingClientRect()
      if (!store || !rect) return null
      return store.screenToCanvas(sx - rect.left, sy - rect.top)
    },
    [x, y]
  )
}

test('a thread window with no layer stays where it opened on the canvas as the view zooms', async () => {
  test.setTimeout(60_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  const before = await threadWindow().boundingBox()
  if (!before) throw new Error('no window')
  const placed = await onCanvas(before.x, before.y)

  const canvas = await editor.canvas.canvas.boundingBox()
  if (!canvas) throw new Error('no canvas')
  await editor.page.mouse.move(canvas.x + canvas.width - 40, canvas.y + canvas.height - 40)
  await editor.page.keyboard.down('Control')
  await editor.page.mouse.wheel(0, -400)
  await editor.page.keyboard.up('Control')

  // On screen it moved with the zoom; on the canvas it is where it was.
  await expect
    .poll(async () => (await threadWindow().boundingBox())?.x)
    .not.toBeCloseTo(before.x, 0)
  const after = await threadWindow().boundingBox()
  if (!after || !placed) throw new Error('no window')
  const still = await onCanvas(after.x, after.y)
  expect(still?.x).toBeCloseTo(placed.x, 0)
  expect(still?.y).toBeCloseTo(placed.y, 0)
})
