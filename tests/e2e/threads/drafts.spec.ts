import { maxOf } from '@open-pencil/std/arrays'

import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The scripted stand-in agent writes a screen over a few seconds when asked for one (画面を作って).
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')

test('a screen shows as the agent writes it, and the edit takes it over without a gap', async () => {
  test.setTimeout(90_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()

  // What each frame draws: layers still being written, whether the document has them, and cursors.
  await editor.page.evaluate(() => {
    const seen: { drafted: number; made: boolean; cursors: number; hidden: number }[] = []
    Object.assign(window, { seenDrafts: seen })
    const look = () => {
      const store = window.openPencil?.getStore?.()
      const leaving = store?.canvasRenderers[0]?.feedback.leaving ?? []
      seen.push({
        drafted: leaving.reduce((count, { layers }) => count + layers.length, 0),
        hidden: [...(store?.canvasRenderers[0]?.feedback.played.values() ?? [])].filter(
          ({ opacity }) => opacity === 0
        ).length,
        cursors: store?.state.presenceCursors.length ?? 0,
        made: [...(store?.graph.getAllNodes() ?? [])].some(({ name }) => name === 'Drafted screen')
      })
      requestAnimationFrame(look)
    }
    look()
  })
  const composer = threadWindow().locator('textarea')
  await composer.fill('画面を作って')
  await composer.press('Enter')
  await expect(threadWindow()).toContainText('画面を作りました。', { timeout: 60_000 })

  const seen = await editor.page.evaluate(
    () =>
      Reflect.get(window, 'seenDrafts') as {
        drafted: number
        made: boolean
        cursors: number
        hidden: number
      }[]
  )
  const before = seen.filter(({ made }) => !made).map(({ drafted }) => drafted)
  expect(maxOf(before)).toBeGreaterThan(8)
  // It grew in steps, and was never taken away before the document had it.
  expect(new Set(before).size).toBeGreaterThan(2)
  expect(before.at(-1)).toBe(maxOf(before))
  expect(seen.at(-1)).toMatchObject({ drafted: 0, made: true })
  // The layers drawn already stay as they are: only what was written last may still come in.
  const taken = seen.find(({ drafted, made }) => made && drafted === 0)
  expect(taken?.hidden).toBeLessThan(6)
  // The agent is at it from its first word, before any call of its reached the app.
  expect(seen.some(({ drafted, made, cursors }) => drafted > 1 && !made && cursors > 0)).toBe(true)
})
