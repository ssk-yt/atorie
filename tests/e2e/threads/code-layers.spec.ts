import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The scripted stand-in agent (`OPENFIGMA_THREADS_RUNNER`, playwright.config.ts) makes code
// layers for real through the MCP server: asked to lift something on hover (浮かせて) it makes
// one; asked for a broken one (壊れたアニメ) its code throws and the runtime contract refuses it.
const editor = useEditorSetup()

const panel = () => editor.page.getByTestId('layers-panel')
const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')

async function send(text: string) {
  const composer = threadWindow().locator('textarea')
  await composer.fill(text)
  await composer.press('Enter')
}

/** The code layer named `name`: its ID, values, and whether its poster image is in the file. */
function codeLayerNamed(name: string) {
  return editor.page.evaluate((wanted) => {
    const graph = window.openPencil?.getStore?.().graph
    const node = graph && [...graph.getAllNodes()].find((n) => n.name === wanted)
    if (!graph || !node) return null
    const entry = node.pluginData.find((data) => data.key === 'codeLayer')
    const parsed: unknown = entry ? JSON.parse(entry.value) : null
    const values = parsed && typeof parsed === 'object' && 'params' in parsed ? parsed.params : null
    const layer =
      values && typeof values === 'object'
        ? { params: Object.fromEntries(Object.entries(values)) }
        : null
    const fill = node.fills[0]
    return {
      id: node.id,
      params: layer?.params ?? null,
      poster: fill?.type === 'IMAGE' && !!fill.imageHash && graph.images.has(fill.imageHash),
      posterHash: fill?.imageHash ?? null
    }
  }, name)
}

test('an agent makes a code layer that plays on the canvas, tuned from the console without it', async () => {
  test.setTimeout(90_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(editor.page.getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('カードをホバーで浮かせて')
  await expect(threadWindow()).toContainText('ホバーで浮くアニメーションを作りました。')

  // It is a frame showing its poster, holding its code and the values its agent exposed.
  await expect
    .poll(() => codeLayerNamed('Hover lift'))
    .toMatchObject({
      params: { duration: 900, lift: 10, tint: '#7c3aed' },
      poster: true
    })
  const layer = await codeLayerNamed('Hover lift')
  if (!layer) throw new Error('No code layer')

  // Selected, its console shows those values; played, its code runs over the layer.
  await threadWindow().getByRole('button', { name: '閉じる' }).click()
  await editor.page.evaluate((id) => window.openPencil?.getStore?.().select([id]), layer.id)
  const console = editor.page.getByRole('tabpanel').filter({ hasText: '浮かせる高さ' })
  await expect(console).toBeVisible()
  await console.getByRole('button', { name: '再生' }).click()
  await expect(
    editor.page.locator(`[data-code-layer-player][data-node-id="${layer.id}"] iframe`)
  ).toHaveCount(1)
  // The playing bar says so, and finds it.
  await expect(editor.page.getByRole('button', { name: '再生中のものを順に表示' })).toBeVisible()

  // A value typed in the console is the layer's at once, and undo takes it back.
  await console.getByRole('button', { name: '10 px' }).click()
  await console.locator('input:focus').fill('24')
  await console.locator('input:focus').press('Enter')
  await expect.poll(async () => (await codeLayerNamed('Hover lift'))?.params?.lift).toBe(24)
  await editor.page.keyboard.press('ControlOrMeta+z')
  await expect.poll(async () => (await codeLayerNamed('Hover lift'))?.params?.lift).toBe(10)

  // A value its first frame shows takes the poster again once it settles, in the same undo step.
  await console.locator('input[type="color"]').fill('#10b981')
  await expect
    .poll(async () => (await codeLayerNamed('Hover lift'))?.posterHash, { timeout: 10_000 })
    .not.toBe(layer.posterHash)
  expect((await codeLayerNamed('Hover lift'))?.params?.tint).toBe('#10b981')
  // Undo belongs to the document once the field is left, not to the field.
  await console.locator('input[type="color"]').blur()
  await editor.page.keyboard.press('ControlOrMeta+z')
  await expect
    .poll(() => codeLayerNamed('Hover lift'))
    .toMatchObject({
      params: { tint: '#7c3aed' },
      posterHash: layer.posterHash
    })

  // Stopped, the frame goes and the canvas shows the poster again.
  await console.getByRole('button', { name: '停止' }).click()
  await expect(editor.page.locator('[data-code-layer-player] iframe')).toHaveCount(0)
})

test('code that throws before it is ready is refused, and no layer is made', async () => {
  test.setTimeout(90_000)
  await panel().getByText('スレッド', { exact: true }).click()
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
  await send('壊れたアニメを作って')
  await expect(threadWindow()).toContainText('コードが動かなかったので')
  expect(await codeLayerNamed('Broken')).toBeNull()
})
