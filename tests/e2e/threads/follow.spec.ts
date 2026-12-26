import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// The conversation follows a reply as it streams in only while the person is at its end.
const editor = useEditorSetup()

const threadWindow = () => editor.page.locator('[data-thread-window][data-focused]')
const conversation = () => threadWindow().getByTestId('thread-conversation')
const place = () =>
  conversation().evaluate((el) => ({
    top: Math.round(el.scrollTop),
    below: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
    height: el.scrollHeight
  }))

async function send(text: string) {
  await threadWindow().locator('textarea').fill(text)
  await threadWindow().locator('textarea').press('Enter')
}

test('a reply streaming in stays put for someone reading above, and is followed at its end', async () => {
  test.setTimeout(60_000)
  const { page } = editor
  const panel = page.getByTestId('layers-panel')
  await panel.getByText('スレッド', { exact: true }).click()
  await expect(page.getByTestId('companion-status')).toContainText('接続済み')
  await panel.getByRole('button', { name: /^新しいスレッド/ }).click()

  await send('長く説明して')
  await expect(conversation()).toContainText('30 行目です。')
  expect((await place()).below).toBeLessThan(60)

  // A little up is enough, and it stays there as more comes.
  await conversation().hover()
  await page.mouse.wheel(0, -40)
  await expect.poll(async () => (await place()).below).toBeGreaterThan(60)
  const before = await place()
  await expect.poll(async () => (await place()).height).toBeGreaterThan(before.height + 400)
  expect((await place()).top).toBe(before.top)

  // Back at the end, it follows again.
  await page.mouse.wheel(0, 100_000)
  await expect.poll(async () => (await place()).below).toBeLessThan(60)
  const again = await place()
  await expect.poll(async () => (await place()).height).toBeGreaterThan(again.height + 200)
  expect((await place()).below).toBeLessThan(60)

  // The reply ends without pulling someone who reads above it, and what they send is in sight.
  await page.mouse.wheel(0, -600)
  await expect(threadWindow().getByTestId('thread-progress')).toBeHidden({ timeout: 15_000 })
  expect((await place()).below).toBeGreaterThan(200)
  await send('次です')
  await expect(conversation()).toContainText('受け取りました: 次です')
  await expect.poll(async () => (await place()).below).toBeLessThan(5)
})
