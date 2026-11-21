import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The scripted stand-in agent (`OPENFIGMA_THREADS_RUNNER`, playwright.config.ts) works with other
// threads for real through the MCP server: asked to get a review (見てもらって) it starts a thread,
// which answers back; asked to play ping-pong (ピンポンして) both sides answer until the hop limit.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')

async function send(text: string) {
  const composer = threadWindow().locator('textarea')
  await composer.fill(text)
  await composer.press('Enter')
}

test('a thread asks another for a review, and the answer comes back into it', async () => {
  test.setTimeout(90_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  const asking = threadWindow()
  const id = await asking.getAttribute('data-thread-window')
  const window = editor.page.locator(`[data-thread-window="${id}"]`)

  await send('critic に見てもらって')
  await expect(window).toContainText('頼みました。')
  // The thread it started shows as a chip on the call, and in the list.
  await expect(window.getByText('見てください: ボタン').first()).toBeVisible()
  // The answer arrives as a message from that thread, and the asking agent takes it.
  await expect(window).toContainText('届いた')
  await expect(window).toContainText('見ました: よいです')
  await expect(window).toContainText('受け取りました:')
})

test('agents passing messages back and forth stop at the hop limit, and the person is told', async () => {
  test.setTimeout(90_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('ピンポンして')
  await expect(editor.page.getByText(/ホップ上限 3 に達しました/).first()).toBeVisible({
    timeout: 60_000
  })
})

test('threads an orchestrating agent starts nest under its thread in the list', async () => {
  test.setTimeout(90_000)
  const panel = () => editor.page.getByTestId('layers-panel')
  await panel().getByRole('button', { name: 'Agents', exact: true }).click()
  // The document has every template agent; the threads here start with designer.
  await editor.page
    .getByRole('dialog')
    .getByRole('tab', { name: /designer/ })
    .click()
  await editor.page.getByRole('switch', { name: 'まとめ役' }).click()
  await editor.page.getByRole('button', { name: '保存', exact: true }).click()
  await editor.page.keyboard.press('Escape')

  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('critic に見てもらって')
  await expect(threadWindow()).toContainText('受け取りました:')
  // The thread it started is folded under it, and shows once unfolded.
  const show = panel().getByRole('button', { name: '立てたスレッドを表示' }).first()
  await expect(show).toBeVisible()
  await show.click()
  await expect(panel()).toContainText('見てください: ボタン')
})
