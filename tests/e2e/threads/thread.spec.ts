import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The dev server's Companion runs the scripted stand-in agent here (`OPENFIGMA_THREADS_RUNNER`,
// playwright.config.ts): it calls one tool and echoes the message, and recalls a passphrase given
// earlier in the thread, which only a conversation resumed from the shared transcript can.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window]').first()

async function send(text: string) {
  const composer = threadWindow().locator('textarea')
  await composer.fill(text)
  await composer.press('Enter')
}

test('a thread started from the panel runs its agent and remembers earlier turns', async () => {
  test.setTimeout(60_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')

  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('合言葉は「みかん」です。ボタンを青くして')

  await expect(threadWindow()).toContainText(
    '受け取りました: 合言葉は「みかん」です。ボタンを青くして'
  )
  await expect(threadWindow()).toContainText('get_selection')
  await expect(threadWindow().getByRole('button', { name: '送信' })).toBeVisible()

  await send('合言葉は何でしたか')
  await expect(threadWindow()).toContainText('合言葉は「みかん」です。')
  await expect(panel()).toContainText('完了')
})
