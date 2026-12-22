import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The dev server's Companion runs the scripted stand-in agent here (`ATORIE_THREADS_RUNNER`,
// playwright.config.ts): it calls one tool and echoes the message, and recalls a passphrase given
// earlier in the thread, which only a conversation resumed from the shared transcript can.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
// The window in front: a thread started from the panel opens focused, beside any still open.
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')

async function send(text: string) {
  const composer = threadWindow().locator('textarea')
  await composer.fill(text)
  await composer.press('Enter')
}

test('a thread started from the panel runs its agent and remembers earlier turns', async () => {
  test.setTimeout(60_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  // Without a Companion paired here, threads run beside the server the editor came from.
  await expect(editor.page.getByTestId('companion-place')).toContainText('サーバー')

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

test('a call that needs permission waits for the box and goes on once answered', async () => {
  test.setTimeout(60_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')

  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('eval でページ名を調べて')

  // `eval` is asked for even in Auto (03 §1.5).
  const box = threadWindow().getByTestId('thread-permission')
  await expect(box).toContainText('許可を求めています: eval')
  await expect(box).toContainText('return figma.currentPage.name')
  await expect(box).toContainText('秒で自動拒否')
  await expect(panel()).toContainText('eval の許可を待っています')

  await box.getByTestId('permission-allow').click()
  await expect(box).toBeHidden()
  await expect(threadWindow()).toContainText('eval の呼び出しが終わりました。')
  await expect(panel()).toContainText('完了')

  // Denied this time: the call fails and the run still finishes.
  await send('もう一度 eval して')
  await expect(box).toBeVisible()
  await box.getByTestId('permission-deny').click()
  await expect(box).toBeHidden()
  await expect(threadWindow().getByText('eval の呼び出しが終わりました。')).toHaveCount(2)
})

test('a page with no browser to open it asks to download one, then goes on', async () => {
  test.setTimeout(60_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('https://example.com を見て')

  const box = threadWindow().getByTestId('thread-permission')
  await expect(box).toContainText('ページを見るには、ブラウザが必要です')
  await expect(panel()).toContainText('ブラウザのダウンロードの許可を待っています')
  await expect(box.getByTestId('permission-allow-thread')).toBeHidden()
  await box.screenshot({ path: test.info().outputPath('download-box.png') })
  await box.getByTestId('permission-install-browser').click()
  await expect(panel()).toContainText('ページを見るブラウザをダウンロード中')
  await expect(threadWindow()).toContainText('ページを見ました。')
  await expect(threadWindow()).toContainText('browser_open')
})

test('the composer runs the next message on the chosen model, and the ring fills', async () => {
  test.setTimeout(60_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  const footer = threadWindow().locator('footer')

  // The stand-in offers two models; the agent's `opus` is not one of them.
  await footer.getByRole('button', { name: 'opus' }).click()
  const menu = editor.page.getByTestId('model-menu')
  await expect(menu).toContainText('Scripted L')
  await menu.getByRole('button', { name: 'Scripted S' }).click()
  await expect(footer).toContainText('Scripted S')
  await send('こんにちは')
  await expect(threadWindow()).toContainText('受け取りました: こんにちは')
  await expect(threadWindow()).not.toContainText('が使えないため')
  await expect(footer.getByTestId('context-ring')).not.toHaveAttribute(
    'aria-label',
    'コンテキストウィンドウ 0% 使用'
  )
})

test('a thread goes on with another coding agent, found by its name', async () => {
  test.setTimeout(60_000)
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  const footer = threadWindow().locator('footer')
  await send('こんにちは')
  await expect(threadWindow()).toContainText('受け取りました: こんにちは')

  await footer.getByTestId('thread-model').click()
  const menu = editor.page.getByTestId('model-menu')
  await menu.getByTestId('model-menu-agy').click()
  await expect(menu).toContainText('Scripted L')
  await menu.screenshot({ path: test.info().outputPath('model-menu.png') })
  await menu.getByRole('textbox').fill('codex small')
  await expect(menu.getByRole('button', { name: 'Scripted S' })).toHaveCount(1)
  await menu.getByRole('textbox').press('Enter')
  await expect(menu).toBeHidden()
  await expect(footer).toContainText('Scripted S')
  await send('続けて')
  await expect(threadWindow()).toContainText('受け取りました: 続けて')
  await expect(threadWindow()).toContainText('受け取りました: こんにちは')
})

test('a model this machine lacks runs on the nearest, and the conversation says so', async () => {
  test.setTimeout(60_000)
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('こんにちは')
  await expect(threadWindow()).toContainText('opus が使えないため Scripted L で実行')
  await expect(threadWindow()).toContainText('受け取りました: こんにちは')
})

test('a file sent with a message reaches the agent in its working folder', async () => {
  test.setTimeout(60_000)
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await threadWindow()
    .locator('input[type=file]')
    .setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes') })
  await expect(threadWindow().locator('footer')).toContainText('notes.md')
  await send('このファイルを読んで')
  // The stand-in echoes the whole message it got, with the path the Companion wrote the file to.
  await expect(threadWindow()).toContainText('attachments/notes.md (text/markdown, 7 bytes)')
  await expect(threadWindow().locator('footer')).not.toContainText('notes.md')
})

test('a thread is found by what was said in it, put away, and brought back', async () => {
  test.setTimeout(60_000)
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('ふくろうの色を調べて')
  await expect(threadWindow()).toContainText('受け取りました: ふくろうの色を調べて')

  const search = panel().getByRole('textbox', { name: 'スレッドを検索' })
  await search.fill('ふくろう')
  const row = panel().getByRole('listitem').filter({ hasText: 'ふくろう' }).first()
  await expect(row).toBeVisible()
  await row.hover()
  await row.getByRole('button', { name: 'アーカイブ' }).click()
  await expect(panel().getByText('「ふくろう」に合うスレッドはありません')).toBeVisible()

  await panel().getByRole('button', { name: 'アーカイブ済みのスレッド' }).click()
  const archived = panel().getByRole('listitem').filter({ hasText: 'ふくろう' }).first()
  await archived.getByRole('button', { name: '元に戻す' }).click()
  await panel().getByRole('button', { name: 'スレッドに戻る' }).click()
  await expect(panel().getByRole('listitem').filter({ hasText: 'ふくろう' }).first()).toBeVisible()
  await search.fill('')
})
