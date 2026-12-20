import { expect, test } from '@playwright/test'

import type { checkCodeLayer as CheckCodeLayer } from '@/app/code-layers/check'
import type { evaluateDesignJSX as EvaluateDesignJSX } from '@/app/code/sandbox/evaluate'

import { CanvasHelper } from '#tests/helpers/canvas'

/** The scripts the site Cloud serves allows (`SITE_CONTENT_SECURITY_POLICY`): no inline ones. */
const SITE_SCRIPTS = "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob:"

test.beforeEach(async ({ page }) => {
  await page.goto('/?test')
  await new CanvasHelper(page).waitForInit()
  // The development server sends no policy; a frame's `srcdoc` would take this one on as well.
  await page.evaluate((policy) => {
    const meta = document.createElement('meta')
    meta.httpEquiv = 'Content-Security-Policy'
    meta.content = policy
    document.head.append(meta)
  }, SITE_SCRIPTS)
})

test('a code layer runs where the site allows no inline script', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const modulePath = '/src/app/code-layers/check.ts'
    const { checkCodeLayer } = (await import(/* @vite-ignore */ modulePath)) as {
      checkCodeLayer: typeof CheckCodeLayer
    }
    const code =
      '<div id="box"></div><script>console.log(self.origin); ofl.onParams((p) => { box.textContent = p.label })</script>'
    const check = await checkCodeLayer(
      { code, importmapOrigins: [], params: { label: 'hello' } },
      { width: 40, height: 20 }
    )
    return { ...check, still: check.ok && check.still.ok }
  })
  // Its origin is opaque, so it reaches nothing of the app.
  expect(result).toEqual({ ok: true, still: true, logs: [{ level: 'log', text: 'null' }] })
})

test('design JSX runs where the site allows no inline script', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const modulePath = '/src/app/code/sandbox/evaluate.ts'
    const { evaluateDesignJSX } = (await import(/* @vite-ignore */ modulePath)) as {
      evaluateDesignJSX: typeof EvaluateDesignJSX
    }
    return evaluateDesignJSX('<Frame w={320} />')
  })
  expect(result.ok).toBe(true)
})

test('the page code is written into takes none outside a sandboxed frame', async ({ page }) => {
  const taken = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const frame = document.createElement('iframe')
        frame.src = '/sandbox-frame.html'
        frame.addEventListener('load', () => {
          frame.contentWindow?.postMessage({ html: '<p id="taken"></p>' }, '*')
          setTimeout(() => resolve(frame.contentDocument?.getElementById('taken') !== null), 500)
        })
        document.body.append(frame)
      })
  )
  expect(taken).toBe(false)
})
