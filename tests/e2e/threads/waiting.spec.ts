import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// Messages sent while the agent works (05 §5.6): Enter puts them in line behind the run, Ctrl+Enter
// stops it for them, and a run the person stops sends none of them.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')
const composer = () => threadWindow().locator('textarea')
const messages = () =>
  threadWindow().locator('[class*="group/line"]').filter({ hasNotText: 'が使えないため' })
const waiting = () => threadWindow().getByTestId('thread-waiting')
const box = () => threadWindow().getByTestId('thread-permission')
const row = () => panel().locator('li[data-focused]')

async function newThread() {
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
}

async function send(text: string, key = 'Enter') {
  await composer().fill(text)
  await composer().press(key)
}

test('messages sent while the agent works go in order once it is done', async () => {
  test.setTimeout(90_000)
  await newThread()
  await send('eval でページ名を調べて')
  await expect(box()).toBeVisible()
  await send('一つ目')
  await send('二つ目')
  await send('三つ目')
  await expect(composer()).toHaveValue('')
  await expect(waiting().getByRole('listitem')).toHaveText(['一つ目', '二つ目', '三つ目'])
  await threadWindow().screenshot({ path: test.info().outputPath('waiting.png') })
  await waiting().getByTestId('thread-waiting-drop').nth(1).click()
  await expect(messages()).toHaveCount(2)

  await box().getByTestId('permission-allow').click()
  await expect(messages().last()).toContainText('受け取りました: 三つ目')
  await expect(waiting()).toBeHidden()
  await expect(messages()).toHaveCount(6)
  await expect(messages().nth(1)).toContainText('eval の呼び出しが終わりました。')
  await expect(messages().nth(3)).toContainText('受け取りました: 一つ目')
})

test('Ctrl+Enter stops the run and goes at once, before what waits', async () => {
  test.setTimeout(90_000)
  await newThread()
  await send('じっくり考えて')
  await expect(threadWindow().getByTestId('thread-reply-pending')).toBeVisible()
  await expect(row()).toContainText('実行中')
  await send('あとで')
  await send('いますぐ', 'Control+Enter')
  // Its run would think for 20 s: the reply comes well before.
  await expect(messages().filter({ hasText: '受け取りました: いますぐ' })).toBeVisible({
    timeout: 15_000
  })
  await expect(messages().last()).toContainText('受け取りました: あとで')
  await expect(waiting()).toBeHidden()
  await expect(threadWindow()).not.toContainText('考えました。')
})

test('a run the person stops sends nothing that waits, until they send again', async () => {
  test.setTimeout(90_000)
  await newThread()
  await send('eval でページ名を調べて')
  await expect(box()).toBeVisible()
  await send('待つ指示')
  await composer().press('Escape')
  await expect(box()).toBeHidden()
  await expect(waiting()).toContainText('保留中')
  await threadWindow().screenshot({ path: test.info().outputPath('held.png') })
  await editor.page.waitForTimeout(2500)
  await expect(messages().filter({ hasText: '受け取りました' })).toHaveCount(0)

  // Taken back to be written again, then sent: the thread is at rest.
  await waiting().getByTestId('thread-waiting-edit').click()
  await expect(composer()).toHaveValue('待つ指示')
  await expect(waiting()).toBeHidden()
  await composer().press('Enter')
  await expect(messages().last()).toContainText('受け取りました: 待つ指示')
})
