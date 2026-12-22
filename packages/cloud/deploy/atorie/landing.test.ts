import { describe, expect, test } from 'bun:test'

import { landingPage, RELEASES_KEY, showsLanding, type LandingEnv } from './landing'

const visit = (path: string, cookie?: string, method = 'GET') =>
  new Request(`https://editor.example${path}`, {
    method,
    headers: cookie ? { Cookie: cookie } : {}
  })
const SESSION = 'theme=dark; __Secure-better-auth.session_token=abc.def'

describe('the front page', () => {
  test('is what the root shows without a session', () => {
    expect(showsLanding(visit('/'))).toBe(true)
    expect(showsLanding(visit('/welcome'))).toBe(true)
    expect(showsLanding(visit('/', 'theme=dark'))).toBe(true)
    expect(showsLanding(visit('/', '__Secure-better-auth.session_token='))).toBe(true)
  })

  test('leaves the root to the editor with one', () => {
    expect(showsLanding(visit('/', SESSION))).toBe(false)
    expect(showsLanding(visit('/welcome', SESSION))).toBe(false)
    expect(showsLanding(visit('/download', SESSION))).toBe(true)
  })

  test('leaves every other address to Cloud', () => {
    for (const path of ['/?local', '/share/a', '/documents/a', '/auth/sign-in', '/api/x', '/demo'])
      expect(showsLanding(visit(path))).toBe(false)
    expect(showsLanding(visit('/', undefined, 'POST'))).toBe(false)
  })

  const page = '<!-- releases -->'
  const env = (releases: LandingEnv['RELEASES']['get']): LandingEnv => ({
    ASSETS: { fetch: async () => new Response(page) },
    RELEASES: { get: releases }
  })

  test('carries the releases, which cannot end their script', async () => {
    const list = JSON.stringify([{ version: '1.0.0', notes: [['修正', ['</script>$&']]] }])
    const answer = await landingPage(
      visit('/'),
      env(async (key) => (key === RELEASES_KEY ? { text: async () => list } : null))
    )
    const html = await answer.text()
    expect(html.match(/<\/script>/g)).toHaveLength(1)
    const data = html.slice(html.indexOf('>') + 1, html.lastIndexOf('</script>'))
    expect(JSON.parse(data)).toEqual(JSON.parse(list))
    expect(answer.headers.get('Cache-Control')).toContain('no-store')
  })

  test('has the place for them', async () => {
    const file = Bun.file(new URL('download/index.html', import.meta.url))
    expect((await file.text()).split(page)).toHaveLength(2)
  })

  test('opens without the list', async () => {
    for (const get of [
      async () => null,
      async () => {
        throw new Error('R2 is down')
      }
    ])
      expect(await (await landingPage(visit('/'), env(get))).text()).toContain('id="releases">[]<')
  })
})
