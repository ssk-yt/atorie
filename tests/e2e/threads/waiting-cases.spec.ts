import { expect, test, useEditorSetup } from '#tests/e2e/fixtures'

// What becomes of the messages in line (05 §5.6) when the person stops, sends more, or looks away.
const editor = useEditorSetup()

const page = () => editor.page
const panel = () => page().getByTestId('layers-panel')
const threadWindow = () => page().locator('[data-thread-window][data-focused]')
const composer = () => threadWindow().locator('textarea')
const conversation = () => threadWindow().locator('[class*="group/line"]')
/** The agent's replies to messages it echoes, in order. */
const replies = () => conversation().filter({ hasText: '受け取りました: ' })
const waiting = () => threadWindow().getByTestId('thread-waiting')
const inLine = () => waiting().getByRole('listitem')
const row = () => panel().locator('li[data-focused]')
/** Longer than the line takes to send its next message, were it to. */
const LONG_ENOUGH_MS = 2_500

async function newThread() {
  await panel().getByText('スレッド', { exact: true }).click()
  await expect(page().getByTestId('companion-status')).toContainText('接続済み')
  await panel()
    .getByRole('button', { name: /^新しいスレッド/ })
    .click()
}

async function send(text: string, key = 'Enter') {
  await composer().fill(text)
  await composer().press(key)
}

/** A run at work for some seconds, with something of it shown. */
async function atWork() {
  await newThread()
  await send('ゆっくり作業して')
  await expect(threadWindow()).toContainText('get_selection')
}

async function expectReplies(...texts: string[]) {
  await expect(replies()).toHaveText(
    texts.map((text) => new RegExp(`受け取りました: ${text}`)),
    { timeout: 15_000 }
  )
  await expect(row()).toContainText('完了')
}

test('Escape on a run at work holds both in line; sending one lets the other follow', async () => {
  test.setTimeout(60_000)
  await atWork()
  await send('A です')
  await send('B です')
  await composer().press('Escape')
  await expect(waiting()).toContainText('保留中')
  await expect(inLine()).toHaveText(['A です', 'B です'])
  await expect(row()).toContainText('完了')
  await page().waitForTimeout(LONG_ENOUGH_MS)
  await expect(replies()).toHaveCount(0)
  await expect(composer()).toHaveValue('')

  // The second first: the one before it follows.
  await waiting().getByTestId('thread-waiting-now').nth(1).click()
  await expectReplies('B です', 'A です')
  await expect(waiting()).toBeHidden()
})

test('Escape before the agent begins returns that message, and the line stays held', async () => {
  test.setTimeout(60_000)
  await newThread()
  await send('じっくり考えて')
  await expect(threadWindow().getByTestId('thread-reply-pending')).toBeVisible()
  await send('A です')
  await send('B です')
  await composer().press('Escape')
  await expect(composer()).toHaveValue('じっくり考えて')
  await expect(inLine()).toHaveText(['A です', 'B です'])
  await expect(waiting()).toContainText('保留中')

  // A second Escape has nothing left to stop, and loses nothing.
  await composer().press('Escape')
  await expect(inLine()).toHaveCount(2)
  // Mended and sent while the run is still stopping: first, and then those held, in order.
  await send('直しました')
  await expectReplies('直しました', 'A です', 'B です')
})

test('Escape as a message from the line starts returns it, and holds the rest', async () => {
  test.setTimeout(60_000)
  await atWork()
  await send('じっくり考えて')
  await send('B です')
  await expect(threadWindow()).toContainText('ゆっくり終わりました。', { timeout: 15_000 })
  await expect(inLine()).toHaveText(['B です'])
  await expect(threadWindow().getByTestId('thread-reply-pending')).toBeVisible()
  await composer().press('Escape')
  await expect(composer()).toHaveValue('じっくり考えて')
  await expect(waiting()).toContainText('保留中')
  await page().waitForTimeout(LONG_ENOUGH_MS)
  await expect(replies()).toHaveCount(0)
})

test('Escape between two runs keeps the next message from going', async () => {
  test.setTimeout(60_000)
  await newThread()
  await send('eval でページ名を調べて')
  await expect(threadWindow().getByTestId('thread-permission')).toBeVisible()
  await send('A です')
  await composer().focus()
  // Pressed the moment the run is over, before the line looks again.
  await page().evaluate(() => {
    const area = document.querySelector<HTMLElement>('[data-thread-window][data-focused] textarea')
    const stop = new MutationObserver(() => {
      if (!document.querySelector('[data-focused] [data-test-id="thread-send"]')) return
      stop.disconnect()
      area?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    stop.observe(document.body, { childList: true, subtree: true })
  })
  await threadWindow().getByTestId('permission-allow').click()
  await expect(threadWindow()).toContainText('eval の呼び出しが終わりました。')
  await expect(waiting()).toContainText('保留中')
  await page().waitForTimeout(LONG_ENOUGH_MS)
  await expect(replies()).toHaveCount(0)
})

test('Ctrl+Enter twice stops the run once, and both go in the order pressed', async () => {
  test.setTimeout(60_000)
  await atWork()
  await send('あとで')
  await send('急ぎ1', 'Control+Enter')
  await send('急ぎ2', 'Control+Enter')
  await expectReplies('急ぎ1', '急ぎ2', 'あとで')
  await expect(threadWindow()).not.toContainText('ゆっくり終わりました。')
})

test('Ctrl+Enter with nothing going just sends', async () => {
  test.setTimeout(60_000)
  await newThread()
  await send('ふつうに', 'Control+Enter')
  await expectReplies('ふつうに')
  await expect(waiting()).toBeHidden()
})

test('a run that fails holds the line until the person sends', async () => {
  test.setTimeout(60_000)
  await newThread()
  await send('失敗して')
  await expect(row()).toContainText('実行中')
  await send('A です')
  await send('B です')
  await expect(waiting()).toContainText('保留中', { timeout: 15_000 })
  await expect(inLine()).toHaveText(['A です', 'B です'])
  await waiting().getByTestId('thread-waiting-now').first().click()
  await expectReplies('A です', 'B です')
})

test('stopping every agent holds every line', async () => {
  test.setTimeout(60_000)
  await atWork()
  await send('A です')
  await panel().getByRole('button', { name: '動いているエージェントを全部止める' }).click()
  await page().getByRole('button', { name: '全部止める', exact: true }).click()
  await expect(waiting()).toContainText('保留中')
  await page().waitForTimeout(LONG_ENOUGH_MS)
  await expect(replies()).toHaveCount(0)
})

test('a message taken back to be written again joins what the composer holds', async () => {
  test.setTimeout(60_000)
  await atWork()
  await send('A です')
  await send('B です')
  await composer().fill('書きかけ')
  await waiting().getByTestId('thread-waiting-edit').first().click()
  await expect(composer()).toHaveValue('A です\n書きかけ')
  await expect(inLine()).toHaveText(['B です'])
  await expectReplies('B です')
  await expect(composer()).toHaveValue('A です\n書きかけ')
})

test('the line goes on with the thread’s window closed, and behind another document', async () => {
  test.setTimeout(90_000)
  await atWork()
  await send('A です')
  const id = await threadWindow().getAttribute('data-holds-thread')
  const held = id ?? (await row().getAttribute('data-holds-thread'))
  await threadWindow().getByRole('button', { name: '閉じる' }).click()
  await expect(page().locator(`[data-thread-window] [data-holds-thread="${held}"]`)).toHaveCount(0)
  const listed = panel().locator(`li[data-holds-thread="${held}"]`)
  await page().waitForTimeout(7_500)
  await listed.click()
  await expectReplies('A です')

  await send('ゆっくり作業して')
  await expect(conversation().last()).toContainText('get_selection')
  await send('B です')
  await page().getByTestId('tabbar-new').click()
  await expect(page().getByTestId('tabbar-tab')).toHaveCount(2)
  await page().waitForTimeout(8_500)
  await page().getByTestId('tabbar-tab').first().click()
  await expect(replies()).toHaveText([/A です/, /B です/])
  await expect(conversation().filter({ hasText: 'B です' })).toHaveCount(2)
})

test('the conversation says the agent goes on, from sending until its reply is over', async () => {
  test.setTimeout(60_000)
  await newThread()
  await composer().fill('ゆっくり作業して')
  // The longest the window, its stop button up, said nothing of what goes on.
  await page().evaluate(() => {
    const window = document.querySelector<HTMLElement>('[data-thread-window][data-focused]')
    if (!window) throw new Error('No thread window')
    let quietSince: number | null = null
    let longest = 0
    const look = () => {
      const says = window.querySelector(
        '[data-test-id="thread-progress"], [data-test-id="thread-reply-pending"]'
      )
      const going = window.querySelector('[aria-label="止める"]')
      if (going && !says) {
        quietSince ??= performance.now()
        longest = Math.max(longest, performance.now() - quietSince)
      } else quietSince = null
      window.dataset.longestQuiet = String(Math.round(longest))
      requestAnimationFrame(look)
    }
    look()
  })
  await composer().press('Enter')
  await expect(threadWindow()).toContainText('get_selection')
  await expect(threadWindow().getByTestId('thread-progress')).toHaveText(/作業中\s*0:0\d/)
  await expect(threadWindow()).toContainText('ゆっくり終わりました。', { timeout: 15_000 })
  await expect(row()).toContainText('完了')
  await expect(threadWindow().getByTestId('thread-progress')).toBeHidden()
  expect(Number(await threadWindow().getAttribute('data-longest-quiet'))).toBeLessThan(500)
})
