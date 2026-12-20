import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// A conversation grown past the limit (`ATORIE_THREADS_COMPACT_OVER_BYTES`) is summarized by its
// CLI as the turn ends (03 §3.2): the window says so while it goes, and keeps where it happened.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')
const composer = () => threadWindow().locator('textarea')
const row = () => panel().locator('li[data-focused]')

async function send(text: string) {
  await composer().fill(text)
  await composer().press('Enter')
}

test('a long conversation is summarized, with a line where it happened', async () => {
  test.setTimeout(90_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send(`長い指示 ${'x'.repeat(19_000)}`)
  await expect(threadWindow().getByTestId('thread-compacting')).toContainText(
    'コンテキストを圧縮中'
  )
  await expect(row()).toContainText('コンテキストを圧縮中')
  // Sent meanwhile: it is not refused, and goes once the summary is made.
  await send('続けて')

  const mark = threadWindow().getByTestId('thread-compacted')
  await expect(mark).toContainText('コンテキストが自動的に圧縮されました')
  await expect(threadWindow().getByTestId('thread-compacting')).toBeHidden()
  await expect(threadWindow()).toContainText('受け取りました: 続けて')
  await expect(row()).toContainText('完了')
  await expect(mark).toHaveCount(1)
  await expect(threadWindow()).not.toContainText('Summary of the conversation')
  await expect(composer()).toHaveValue('')
  await mark.scrollIntoViewIfNeeded()
})
