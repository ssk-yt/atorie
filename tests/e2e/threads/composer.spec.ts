import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The composer's words are drawn by a layer behind its textarea, which shows only its caret: both
// must wrap and scroll alike. Scrollbars that take room, as on Windows, are hidden in headless
// Chromium unless asked for.
test.use({
  launchOptions: {
    args: ['--enable-unsafe-swiftshader'],
    ignoreDefaultArgs: ['--hide-scrollbars']
  }
})

const editor = useEditorSetup()

const composer = () => editor.page.locator('[data-thread-window][data-focused] textarea')

/** Where the textarea and the layer that draws its words stand. */
const layers = () =>
  composer().evaluate((area: HTMLTextAreaElement) => {
    const drawn = area.previousElementSibling
    if (!drawn) throw new Error('The composer has no layer behind its textarea')
    return {
      area: { top: area.scrollTop, height: area.scrollHeight, width: area.clientWidth },
      drawn: { top: drawn.scrollTop, height: drawn.scrollHeight, width: drawn.clientWidth },
      end: area.scrollHeight - area.clientHeight
    }
  })

test('a long message stays at its end, its words under its caret, as Japanese is confirmed', async () => {
  const { page } = editor
  await page.getByTestId('layers-panel').getByText('スレッド', { exact: true }).click()
  await expect(page.getByTestId('companion-status')).toContainText('接続済み')
  await page
    .getByTestId('layers-panel')
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await composer().click()

  const input = await page.context().newCDPSession(page)
  // Four lines typed through an input method, then confirmed with Enter.
  const text = 'あ'.repeat(140)
  await input.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length
  })
  await expect.poll(async () => (await layers()).area.top).toBeGreaterThan(0)
  await input.send('Input.insertText', { text })
  await expect(composer()).toHaveValue(text)

  const { area, drawn, end } = await layers()
  expect(area.width).toBeLessThan(
    await composer().evaluate((el) => el.getBoundingClientRect().width - 2)
  )
  expect(drawn.width).toBe(area.width)
  expect(drawn.height).toBe(area.height)
  // The last line shows: only the padding under it may be left to scroll.
  expect(end - area.top).toBeLessThan(8)
  expect(drawn.top).toBeCloseTo(area.top, 0)

  // A new line at the end, and one more word composed on it.
  await page.keyboard.press('Shift+Enter')
  await input.send('Input.imeSetComposition', { text: 'か', selectionStart: 1, selectionEnd: 1 })
  await input.send('Input.insertText', { text: '下' })
  await expect(composer()).toHaveValue(`${text}\n下`)
  const next = await layers()
  expect(next.area.top).toBeGreaterThan(area.top)
  expect(next.drawn.top).toBeCloseTo(next.area.top, 0)
})

test('the Enter that confirms Japanese on a Mac sends nothing; the next one does', async () => {
  const { page } = editor
  await composer().fill('はい')
  // WebKit sends it after the composition ended: only its key code (229) tells it apart.
  const enter = (keyCode: number) =>
    composer().evaluate(
      (area, code) =>
        area.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: code,
            bubbles: true,
            cancelable: true
          })
        ),
      keyCode
    )
  await enter(229)
  await expect(composer()).toHaveValue('はい')
  await expect(
    page.locator('[data-thread-window][data-focused] [class*="group/line"]')
  ).toHaveCount(0)
  await enter(13)
  await expect(composer()).toHaveValue('')
  await expect(page.locator('[data-thread-window][data-focused]')).toContainText(
    '受け取りました: はい'
  )
})
