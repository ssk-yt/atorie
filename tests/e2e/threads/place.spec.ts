import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The scripted stand-in agent takes room for a 1440 by 900 screen when asked to (場所を取って).
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')

test('the window moves beside the room its agent takes, and the view goes with it', async () => {
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await expect(threadWindow()).toBeVisible()
  // A wide layer all around the window, so the nearest room is out of view.
  await editor.page.evaluate(() => {
    const store = window.openPencil?.getStore?.()
    if (!store) throw new Error('No editor')
    store.graph.createNode('RECTANGLE', store.state.currentPageId, {
      name: 'In the way',
      x: -2000,
      y: -2000,
      width: 5000,
      height: 5000
    })
  })
  const composer = threadWindow().locator('textarea')
  await composer.fill('場所を取って')
  await composer.press('Enter')
  await expect(threadWindow()).toContainText('場所を取りました。', { timeout: 30_000 })

  const place = () =>
    editor.page.evaluate(() => {
      const store = window.openPencil?.getStore?.()
      const at = document
        .querySelector('[data-thread-window][data-focused]')
        ?.getBoundingClientRect()
      const area = document
        .querySelector('[data-canvas-overlay="threads"]')
        ?.getBoundingClientRect()
      if (!store || !at || !area) return null
      const { x, y } = store.screenToCanvas(at.left - area.left, at.top - area.top)
      const outside = x - 24 - 1440 >= 3100 || x + 384 <= -2100 || y >= 3100 || y + 520 <= -2100
      const shown = at.left >= area.left && at.right <= area.right && at.top >= area.top
      return { outside, shown }
    })
  await expect.poll(place).toEqual({ outside: true, shown: true })
})
