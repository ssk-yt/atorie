import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The scripted stand-in agent (`OPENFIGMA_THREADS_RUNNER`, playwright.config.ts) makes a box for
// real through the MCP server when asked to (四角を作って), and recalls a passphrase only a
// conversation resumed from the shared transcript knows.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')
const composer = () => threadWindow().locator('textarea')

async function send(text: string) {
  await composer().fill(text)
  await composer().press('Enter')
}

/** The IDs of the layers named `name` in the open document. */
function layersNamed(name: string) {
  return editor.page.evaluate((wanted) => {
    const graph = window.openPencil?.getStore?.().graph
    return graph ? [...graph.getAllNodes()].filter((n) => n.name === wanted).map((n) => n.id) : []
  }, name)
}

test('undoing the last exchange takes its edit back, returns the message, and the agent forgets it', async () => {
  test.setTimeout(90_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()

  await send('合言葉は「みかん」です')
  await expect(threadWindow()).toContainText('受け取りました: 合言葉は「みかん」です')
  await send('合言葉は「ぶどう」です。四角を作って')
  await expect(threadWindow()).toContainText('四角を作りました。')
  await expect.poll(() => layersNamed('Scripted box')).toHaveLength(1)
  await expect(panel()).toContainText('完了')

  await threadWindow().getByTestId('thread-undo-turn').click()
  await expect.poll(() => layersNamed('Scripted box')).toHaveLength(0)
  await expect(threadWindow()).not.toContainText('四角を作りました。')
  await expect(composer()).toHaveValue('合言葉は「ぶどう」です。四角を作って')

  // Its session resumes before the exchange: the earlier passphrase is the one it knows.
  await send('合言葉は何でしたか')
  await expect(threadWindow()).toContainText('合言葉は「みかん」です。')
})

test('undoing after someone changed the same layer asks first, and can leave that change', async () => {
  test.setTimeout(90_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('四角を作って')
  await expect(threadWindow()).toContainText('四角を作りました。')
  await expect(panel()).toContainText('完了')
  const [box] = await layersNamed('Scripted box')

  // Someone renames the box after the run.
  await editor.page.evaluate((id) => {
    window.openPencil?.getStore?.().graph.updateNode(id, { name: 'Renamed box' })
  }, box)
  await threadWindow().getByTestId('thread-undo-turn').click()
  await expect(threadWindow()).toContainText('取り消すと、後から別の人が変えた所も上書きされます')
  await expect(threadWindow()).toContainText('Renamed box の名前')
  // Who changed it and when, as this tab saw: here, you, a moment ago.
  await expect(threadWindow()).toContainText('が たった今')

  await threadWindow().getByTestId('thread-undo-keep').click()
  await expect.poll(() => layersNamed('Renamed box')).toHaveLength(1)
  await expect(threadWindow()).not.toContainText('四角を作りました。')
  await expect(composer()).toHaveValue('四角を作って')
})
