import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// Threads take the built-in AI chat's place in the right panel (05 §7.1): its tab is not there,
// and a docked thread brings the temporary チャット tab.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')

async function send(text: string) {
  const composer = threadWindow().locator('textarea')
  await composer.fill(text)
  await composer.press('Enter')
}

test('the right panel holds docked threads, in place of the built-in AI chat', async () => {
  test.setTimeout(60_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('properties-tab-ai')).toHaveCount(0)
  await expect(editor.page.getByRole('tab', { name: 'チャット' })).toHaveCount(0)
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('合言葉は「りんご」です')
  await expect(threadWindow()).toContainText('受け取りました: 合言葉は「りんご」です')
  await threadWindow().getByRole('button', { name: '右パネルにドック' }).click()
  const chat = editor.page.getByRole('tab', { name: 'チャット' })
  await expect(chat).toBeVisible()
  await expect(
    editor.page.getByRole('tabpanel').filter({ hasText: '合言葉は「りんご」です' })
  ).toBeVisible()
})
