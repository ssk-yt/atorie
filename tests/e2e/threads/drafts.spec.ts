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

  // What each frame draws: layers still being written, those the agent's hand has made of them and of
  // the screen in the document, whether the document has it, and cursors.
  await editor.page.evaluate(() => {
    const seen: { drafted: number; made: boolean; cursors: number; shown: number }[] = []
    Object.assign(window, { seenDrafts: seen })
    const look = () => {
      const store = window.openPencil?.getStore?.()
      const { leaving = [], played = new Map() } = store?.canvasRenderers[0]?.feedback ?? {}
      const all = [...(store?.graph.getAllNodes() ?? [])]
      const screen = all.find(({ name }) => name === 'Drafted screen')
      const landed = all.filter(({ id }) => {
        for (let at = store?.graph.getNode(id); at; at = store?.graph.getNode(at.parentId ?? ''))
          if (at.id === screen?.id) return true
        return false
      })
      const drafts = leaving.flatMap(({ layers }) => layers)
      seen.push({
        drafted: drafts.length,
        shown: [...drafts, ...landed].filter(({ id }) => played.get(id)?.opacity !== 0).length,
        cursors: store?.state.presenceCursors.length ?? 0,
        made: screen !== undefined
      })
      requestAnimationFrame(look)
    }
    look()
  })
  const composer = threadWindow().locator('textarea')
  await composer.fill('画面を作って')
  await composer.press('Enter')
  await expect(threadWindow()).toContainText('画面を作りました。', { timeout: 60_000 })
  // The hand may still be at the last layers when the agent has finished.
  await expect
    .poll(
      () =>
        editor.page.evaluate(
          () => window.openPencil?.getStore?.().canvasRenderers[0]?.feedback.played.size
        ),
      { timeout: 30_000 }
    )
    .toBe(0)

  const seen = await editor.page.evaluate(
    () =>
      Reflect.get(window, 'seenDrafts') as {
        drafted: number
        made: boolean
        cursors: number
        shown: number
      }[]
  )
  const before = seen.filter(({ made }) => !made).map(({ drafted }) => drafted)
  expect(maxOf(before)).toBeGreaterThan(8)
  // It grew in steps, and was never taken away before the document had it.
  expect(new Set(before).size).toBeGreaterThan(2)
  expect(before.at(-1)).toBe(maxOf(before))
  expect(seen.at(-1)).toMatchObject({ drafted: 0, made: true })
  // The hand makes one layer after another, and what it has made stays when the edit lands.
  const shown = seen.map((frame) => frame.shown)
  expect(shown).toEqual(shown.toSorted((a, b) => a - b))
  expect(new Set(shown).size).toBeGreaterThan(8)
  // The agent is at it from its first word, before any call of its reached the app.
  expect(seen.some(({ drafted, made, cursors }) => drafted > 1 && !made && cursors > 0)).toBe(true)
})
