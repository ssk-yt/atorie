import { expectDefined } from '@open-pencil/test-support/assert'

import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The scripted stand-in agent (`OPENFIGMA_THREADS_RUNNER`, playwright.config.ts) makes a box for
// real when asked to (四角を作って), here by a comment that names it.
const editor = useEditorSetup()

const thread = () => editor.page.locator('[data-slot="comment-thread"]')

/** The IDs of the layers named `name` in the open document. */
function layersNamed(name: string) {
  return editor.page.evaluate((wanted) => {
    const graph = window.openPencil?.getStore?.().graph
    return graph ? [...graph.getAllNodes()].filter((n) => n.name === wanted).map((n) => n.id) : []
  }, name)
}

test('a comment that names an agent starts its thread, which the comment card links to', async () => {
  test.setTimeout(90_000)
  await editor.canvas.drawRect(100, 100, 200, 150)
  await editor.page.keyboard.press('KeyC')
  const box = expectDefined(await editor.canvas.canvas.boundingBox(), 'canvas bounds')
  await editor.page.mouse.click(box.x + 150, box.y + 150)
  const composer = editor.page.getByRole('textbox', { name: 'Add a comment' })
  // The `@` list offers the document's agents; one picked stays plain `@name` text.
  await composer.pressSequentially('@desi')
  await editor.page.getByRole('option', { name: 'designer' }).click()
  await composer.pressSequentially('四角を作って')
  await expect(composer).toHaveValue('@designer 四角を作って')
  await composer.press('Enter')

  // The thread opens on its own and its agent does what the comment asked.
  const window = editor.page.locator('[data-thread-window]').first()
  await expect(window).toContainText('四角を作りました。')
  await expect.poll(() => layersNamed('Scripted box')).toHaveLength(1)

  // The comment's card shows the thread it started; the same comment never starts a second.
  await expect(thread().getByRole('button', { name: /@designer 四角を作って/ })).toBeVisible()
  await expect(editor.page.locator('[data-thread-window]')).toHaveCount(1)
})

test('the panel starts a thread for every open comment that has none yet', async () => {
  test.setTimeout(90_000)
  // Out of the way of the canvas: the earlier thread's window closes.
  await editor.page.locator('[data-thread-window]').getByRole('button', { name: '閉じる' }).click()
  const box = expectDefined(await editor.canvas.canvas.boundingBox(), 'canvas bounds')
  for (const [x, text] of [
    [120, '余白を広げて'],
    [220, '色を落ち着かせて']
  ] as const) {
    await editor.page.keyboard.press('KeyC')
    await editor.page.mouse.click(box.x + x, box.y + box.height - 80)
    const composer = editor.page.getByRole('textbox', { name: 'Add a comment' })
    await composer.fill(text)
    await composer.press('Enter')
    await editor.page.keyboard.press('Escape')
  }
  const panel = editor.page.getByTestId('layers-panel')
  await panel.getByText('スレッド', { exact: true }).click()
  await panel.getByTestId('threads-start-for-comments').click()
  // The comment that started a thread already gets none; the two new ones get one each.
  await expect(
    editor.page.getByText('未解決のコメント 2 件にスレッドを始めました').first()
  ).toBeVisible()
  await expect(panel).toContainText('余白を広げて')
  await expect(panel).toContainText('色を落ち着かせて')
})
