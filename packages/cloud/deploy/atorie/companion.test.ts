import { describe, expect, test } from 'bun:test'

import { remoteCompanion } from './companion'

const env = {
  REMOTE_COMPANION_ACCOUNT: 'owner@example.com',
  REMOTE_COMPANION_URL: 'wss://machine.example:1/companion',
  REMOTE_COMPANION_TOKEN: 'a'.repeat(64)
}
const request = (cookie?: string) =>
  new Request('https://editor.example/api/atorie/companion', {
    headers: cookie ? { Cookie: cookie } : {}
  })
/** A Cloud whose session belongs to `user`. */
const signedIn = (user: unknown) => async (asked: Request) => {
  expect(new URL(asked.url).pathname).toBe('/api/auth/get-session')
  expect(asked.headers.get('Cookie')).toBe('session=1')
  return Response.json(user === null ? null : { user })
}

describe('the Companion of one account', () => {
  test('is told to that account, and kept by no cache', async () => {
    const answer = await remoteCompanion(
      request('session=1'),
      env,
      signedIn({ email: 'Owner@example.com', emailVerified: true })
    )
    expect(await answer.json()).toEqual({
      url: env.REMOTE_COMPANION_URL,
      token: env.REMOTE_COMPANION_TOKEN
    })
    expect(answer.headers.get('Cache-Control')).toBe('no-store')
  })

  test('is told to no one else', async () => {
    for (const user of [
      null,
      { email: 'other@example.com', emailVerified: true },
      { email: 'owner@example.com', emailVerified: false },
      { email: 'owner@example.com' }
    ])
      expect((await remoteCompanion(request('session=1'), env, signedIn(user))).status).toBe(404)
    const never = async () => {
      throw new Error('asked without a session')
    }
    expect((await remoteCompanion(request(), env, never)).status).toBe(404)
    expect((await remoteCompanion(request('session=1'), {}, never)).status).toBe(404)
  })
})
