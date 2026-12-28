import { afterEach, expect, test } from 'bun:test'

import { encode } from 'js-base64'

import { money, usagePage } from './usage'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

test('shows yen with the dollars billed, or dollars alone without a rate', () => {
  expect(money(3.08, { yen: 156.2, date: '2026-12-24' })).toBe('約 481 円 ($3.08)')
  expect(money(3.08, null)).toBe('約 $3.08')
})

test('names the rate on the page', async () => {
  const start = new Date(Date.now() - 15 * 86_400_000).toISOString()
  const end = new Date(Date.now() + 15 * 86_400_000).toISOString()
  const project = {
    compute_time_seconds: 36_000,
    consumption_period_start: start,
    consumption_period_end: end
  }
  const answer = async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    return Response.json(
      url.includes('frankfurter') ? { date: '2026-12-24', rates: { JPY: 150 } } : { project }
    )
  }
  globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect })
  const request = new Request('https://atorie.test/usage', {
    headers: { Authorization: `Basic ${encode(':secret')}` }
  })
  const env = { USAGE_PASSWORD: 'secret', NEON_API_KEY: 'key', NEON_PROJECT_ID: 'project' }
  const html = await (await usagePage(request, env, async () => new Response())).text()
  expect(html).toContain('約 159 円 ($1.06)')
  expect(html).toContain('月末に約 318 円 ($2.12)')
  expect(html).toContain('1 ドル = 150.00 円')
})
