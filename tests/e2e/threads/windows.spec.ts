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

test("picking a thread from its layer's list shows its window when the view has left it", async () => {
  test.setTimeout(60_000)
  // The canvas takes the keys again, from the composer the test before left focused, and the
  // rectangle goes clear of the window it left in the middle of the view.
  await editor.canvas.canvas.click({ position: { x: 20, y: 20 } })
  await editor.canvas.drawRect(60, 60, 80, 80)
  await panel().getByText('スレッド', { exact: true }).click()
  // The thread stands beside the rectangle, selected once it exists.
  await expect
    .poll(() =>
      editor.page.evaluate(() => {
        const store = window.openPencil?.getStore?.()
        const rect = store && [...store.graph.getAllNodes()].find((n) => n.type === 'RECTANGLE')
        if (!store || !rect) return false
        store.select([rect.id])
        return store.state.selectedIds.has(rect.id)
      })
    )
    .toBe(true)
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  const composer = threadWindow().locator('textarea')
  await composer.fill('こんにちは')
  await composer.press('Enter')
  const id = await threadWindow().getAttribute('data-thread-window')
  const itsWindow = editor.page.locator(`[data-thread-window="${id}"]`)
  await threadWindow().getByRole('button', { name: '閉じる' }).click()
  await expect(itsWindow).toHaveCount(0)

  // The layer at the right edge of the view: its window, right of it, would open off screen.
  const canvas = await editor.canvas.canvas.boundingBox()
  if (!canvas) throw new Error('no canvas')
  await editor.page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  for (let step = 0; step < 4; step++) {
    await editor.page.mouse.wheel(-100, 0)
    await editor.page.waitForTimeout(50)
  }
  const badge = editor.page.getByRole('button', { name: /^1 本のスレッド/ })
  await badge.click()
  await editor.page.getByTestId('badge-thread-list').locator('li').first().click()

  // The view glides to the window, which ends inside it.
  await expect
    .poll(async () => {
      const box = await itsWindow.boundingBox()
      return !!box && box.x >= canvas.x && box.x + box.width <= canvas.x + canvas.width
    })
    .toBe(true)
})

test('what a thread says can be selected and copied', async () => {
  test.setTimeout(60_000)
  await editor.page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  const composer = threadWindow().locator('textarea')
  await composer.fill('合言葉は「りんご」です')
  await composer.press('Enter')
  const reply = threadWindow().getByText('受け取りました: 合言葉は「りんご」です')
  await expect(reply).toBeVisible()

  // Three clicks select the line; the copy key copies it, not the layers.
  await reply.click({ clickCount: 3 })
  await editor.page.keyboard.press('ControlOrMeta+c')
  await expect
    .poll(() => editor.page.evaluate(() => navigator.clipboard.readText()))
    .toContain('受け取りました: 合言葉は「りんご」です')
})
