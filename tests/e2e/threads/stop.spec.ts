import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// Escape in the thread just sent to, or pressed (05 §5.6): a message its agent has not begun on
// comes back to the composer as if never sent, and a run at work only stops. The scripted agent
// takes 1.5 s to start (`ATORIE_THREADS_SCRIPT_START_MS`), which is the time there is to change
// one's mind.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')
const composer = () => threadWindow().locator('textarea')
/** What the conversation shows, without the composer; `messages` without the Companion's notices. */
const lines = () => threadWindow().locator('[class*="group/line"]')
const messages = () => lines().filter({ hasNotText: 'が使えないため' })
/** The thread's row in the panel, which says its state in words. */
const row = () => panel().locator('li[data-focused]')
const escape = () => editor.page.keyboard.press('Escape')

async function newThread() {
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
}

async function send(text: string) {
  await composer().fill(text)
  await composer().press('Enter')
}

test('a message sent by mistake comes back with Escape, and the agent never hears of it', async () => {
  test.setTimeout(90_000)
  await newThread()
  // The thread's first message, before there is anything else in it.
  await send('合言葉は「みか')
  await expect(composer()).toHaveValue('')
  await escape()
  await expect(composer()).toHaveValue('合言葉は「みか')
  await expect(lines()).toHaveCount(0)

  // Mended and sent again at once, while the first is still stopping.
  await send('合言葉は「みかん」です')
  await expect(messages()).toHaveCount(2)
  await expect(messages().last()).toContainText('受け取りました: 合言葉は「みかん」です')
  await expect(row()).toContainText('完了')

  // A later one, taken back: the exchange before it stays, and is what the agent remembers.
  await send('合言葉は「ぶどう」です')
  await escape()
  await expect(composer()).toHaveValue('合言葉は「ぶどう」です')
  await expect(messages()).toHaveCount(2)
  await expect(row()).toContainText('完了')
  await send('合言葉は何でしたか')
  await expect(messages()).toHaveCount(4)
  await expect(messages().last()).toContainText('合言葉は「みかん」です。')
})

test('a message the agent is still thinking about comes back, before what was typed since', async () => {
  test.setTimeout(90_000)
  await newThread()
  await send('こんにちは')
  await expect(messages().last()).toContainText('受け取りました: こんにちは')
  await expect(row()).toContainText('完了')

  await send('じっくり考えて')
  await expect(threadWindow().getByTestId('thread-reply-pending')).toBeVisible()
  await expect(row()).toContainText('実行中')
  // Sent while it works: refused, and its words stay to be sent later.
  await send('あと、赤で')
  await expect(composer()).toHaveValue('あと、赤で')
  await escape()
  await expect(composer()).toHaveValue('じっくり考えて\nあと、赤で')
  await expect(messages()).toHaveCount(2)
  // Nothing of it stays once its run has stopped.
  await expect(row()).toContainText('完了')
  await expect(messages()).toHaveCount(2)
})

test('a run at work stops where it is, and keeps what it said', async () => {
  test.setTimeout(90_000)
  await newThread()
  await send('eval でページ名を調べて')
  await expect(threadWindow().getByTestId('thread-permission')).toBeVisible()
  // Pressed in the window, with no field focused.
  await messages().first().click()
  await expect(composer()).not.toBeFocused()
  await escape()
  await expect(threadWindow().getByTestId('thread-permission')).toBeHidden()
  await expect(row()).not.toContainText('許可を待っています')
  await expect(messages().first()).toContainText('eval でページ名を調べて')
  await expect(composer()).toHaveValue('')
  await expect(threadWindow().getByRole('button', { name: '止める' })).toBeHidden()
})

test('Escape on the canvas, or in an open menu, leaves the agent at work', async () => {
  test.setTimeout(90_000)
  await newThread()
  await send('eval でページ名を調べて')
  const box = threadWindow().getByTestId('thread-permission')
  await expect(box).toBeVisible()

  const mode = threadWindow().locator('footer').getByRole('button', { name: 'Auto' })
  await mode.click()
  await expect(threadWindow().locator('footer')).toContainText('計画だけ立てて編集しない')
  await escape()
  await expect(threadWindow().locator('footer')).not.toContainText('計画だけ立てて編集しない')
  await expect(box).toBeVisible()

  await editor.canvas.canvas.click({ position: { x: 20, y: 20 } })
  await escape()
  await editor.page.waitForTimeout(500)
  await expect(box).toBeVisible()
  await box.getByTestId('permission-allow').click()
  await expect(messages().last()).toContainText('eval の呼び出しが終わりました。')
})
