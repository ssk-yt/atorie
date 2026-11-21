import { expect, test } from '@playwright/test'

// On a phone the threads live in the bottom sheet, and a thread fills the screen. The scripted
// stand-in agent (`OPENFIGMA_THREADS_RUNNER`, playwright.config.ts) makes a box for real.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

test('a thread started from the bottom sheet opens full screen and runs its agent', async ({
  page
}) => {
  test.setTimeout(90_000)
  await page.goto('/?test')
  await page.getByTestId('mobile-ribbon-threads').click()
  const sheet = page.getByTestId('mobile-drawer-threads')
  await expect(sheet.getByTestId('companion-status')).toContainText('接続済み')
  await sheet.getByRole('button', { name: /^新しいスレッド/ }).click()

  const thread = page.getByTestId('thread-mobile-sheet')
  await expect(thread).toBeVisible()
  await thread.locator('textarea').fill('四角を作って')
  // A phone keyboard's Enter is a new line; the button sends.
  await thread.getByTestId('thread-send').click()
  await expect(thread).toContainText('四角を作りました。')

  await thread.getByRole('button', { name: 'スレッドを閉じる' }).click()
  await expect(thread).toBeHidden()
  await expect(sheet).toContainText('完了')
})
