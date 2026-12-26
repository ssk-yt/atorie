import { expect, test } from '#tests/e2e/fixtures'
import { CanvasHelper } from '#tests/helpers/canvas'

// A desktop window once kept drawing at its old, narrower size, leaving the right side blank: the
// page never acted on the resize. Here the page is not told of it at all.
test('a canvas whose resize was lost takes its size with the next frame it draws', async ({
  page
}) => {
  await page.addInitScript(() => {
    const Observer = window.ResizeObserver
    window.ResizeObserver = class extends Observer {
      constructor(callback: ResizeObserverCallback) {
        super((entries, observer) => {
          if (Reflect.get(window, 'losesResizes') !== true) callback(entries, observer)
        })
      }
    }
  })
  await page.setViewportSize({ width: 1030, height: 800 })
  await page.goto('/?test')
  await new CanvasHelper(page).waitForInit()

  // The canvas is pinned to whole pixels, so it may be off its area by the fraction of one.
  const fills = () =>
    page
      .getByTestId('canvas-area')
      .evaluate((area) =>
        [...area.querySelectorAll('canvas')].map(
          (canvas) => Math.abs(area.clientWidth - canvas.clientWidth) <= 1
        )
      )
  await expect.poll(fills).toEqual([true, true])

  await page.evaluate(() => Reflect.set(window, 'losesResizes', true))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByTestId('canvas-area').hover()
  await page.mouse.wheel(0, 40)
  await expect.poll(fills).toEqual([true, true])
})
