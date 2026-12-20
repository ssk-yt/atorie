/*
 * The Companion a person keeps running on another machine of theirs, told to their account alone
 * (fork, docs/07 §9.1): its address, which answers only inside their tailnet, and its token. The
 * account is a secret of the deployment, as the token is, and neither is in the repository.
 */

export const COMPANION_ROUTE = '/api/atorie/companion'

export type RemoteCompanionEnv = {
  /** The account's verified email address. */
  REMOTE_COMPANION_ACCOUNT?: string
  REMOTE_COMPANION_URL?: string
  REMOTE_COMPANION_TOKEN?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** The verified address of the session's account, as the sign-in server answers it. */
function verifiedEmail(session: unknown): string | null {
  if (!isRecord(session) || !isRecord(session.user)) return null
  const { email, emailVerified } = session.user
  return typeof email === 'string' && emailVerified === true ? email.toLowerCase() : null
}

/**
 * Answers the address and token to the one account they are for; anyone else is told there is
 * nothing here. `fetchCloud` asks this deployment's Cloud whose the request's session is, past the
 * session's cached copy, so one signed out elsewhere gets nothing.
 */
export async function remoteCompanion(
  request: Request,
  env: RemoteCompanionEnv,
  fetchCloud: (request: Request) => Promise<Response>
): Promise<Response> {
  const nothing = () =>
    new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  const {
    REMOTE_COMPANION_ACCOUNT: account,
    REMOTE_COMPANION_URL: url,
    REMOTE_COMPANION_TOKEN: token
  } = env
  const cookie = request.headers.get('Cookie')
  if (!account || !url || !token || !cookie) return nothing()
  const session = await fetchCloud(
    new Request(new URL('/api/auth/get-session?disableCookieCache=true', request.url), {
      headers: { Cookie: cookie }
    })
  )
  if (!session.ok) return nothing()
  const email = verifiedEmail(await session.json().catch(() => null))
  if (email !== account.toLowerCase()) return nothing()
  return Response.json({ url, token }, { headers: { 'Cache-Control': 'no-store' } })
}
