import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import * as v from 'valibot'

import {
  createCloudAPIClient,
  discoverCloud,
  pollCloudDeviceToken,
  requestCloudDeviceAuthorization,
  type CloudAPIClient
} from '@open-pencil/cloud/client'
import { errorMessage } from '@open-pencil/std/errors'
import { randomHex } from '@open-pencil/std/random'
import { SECOND_MS } from '@open-pencil/std/timing'

/** How long a call waits for the person to approve in the browser before it answers with how. */
const APPROVAL_WAIT_MS = 45 * SECOND_MS

const keptSchema = v.object({ server: v.string(), token: v.pipe(v.string(), v.minLength(1)) })

export type AccountOptions = {
  /** The Cloud's address, such as https://atorie.ssk.yt. */
  server: string
  /** Where the sign-in is kept, readable by this user only. */
  file: string
  /** A personal access token to use instead of signing in. */
  token?: string
  openBrowser: (url: string) => void
  approvalWaitMs?: number
}

type SignIn = { message: string; done: Promise<string>; failed: string | null }

/** This machine's sign-in to Atorie Cloud, made in the browser the first time it is needed. */
export function createAccount(options: AccountOptions) {
  const { server, file } = options
  const waitMs = options.approvalWaitMs ?? APPROVAL_WAIT_MS
  let discovery: ReturnType<typeof discoverCloud> | null = null
  let token: string | null = options.token ?? null
  let signIn: SignIn | null = null

  function discover() {
    discovery ??= discoverCloud(server).catch((error: unknown) => {
      discovery = null
      throw error
    })
    return discovery
  }

  async function keptToken(): Promise<string | null> {
    const text = await readFile(file, 'utf8').catch(() => null)
    if (text === null) return null
    const kept = v.safeParse(v.pipe(v.string(), v.parseJson(), keptSchema), text)
    return kept.success && kept.output.server === server ? kept.output.token : null
  }

  async function keep(made: string) {
    await mkdir(dirname(file), { recursive: true })
    const draft = `${file}.${randomHex(4)}`
    await writeFile(draft, JSON.stringify({ server, token: made }), { mode: 0o600 })
    await rename(draft, file)
  }

  async function startSignIn(): Promise<SignIn> {
    const cloud = await discover()
    const connection = `mcp-${randomHex(8)}`
    const authorization = await requestCloudDeviceAuthorization(cloud, connection)
    const url = authorization.verification_uri_complete
    options.openBrowser(url)
    const started: SignIn = {
      message:
        `Atorie needs the person to sign in once. Ask them to open ${url} in their browser and ` +
        `approve the code ${authorization.user_code}, then call this tool again.`,
      failed: null,
      done: pollCloudDeviceToken(cloud, connection, authorization).then(async (answer) => {
        await keep(answer.access_token)
        return answer.access_token
      })
    }
    // Nobody may be waiting when it ends; the next call reads how it did.
    started.done.catch((error: unknown) => {
      started.failed = errorMessage(error)
    })
    return started
  }

  async function signedInToken(): Promise<string> {
    // Another agent's process may have signed in meanwhile.
    token ??= await keptToken()
    if (token) return token
    if (!signIn || signIn.failed) signIn = await startSignIn()
    const waiting = signIn
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(waiting.message)), waitMs)
    })
    try {
      token = await Promise.race([waiting.done, late])
    } finally {
      clearTimeout(timer)
    }
    signIn = null
    return token
  }

  return {
    async client(): Promise<CloudAPIClient> {
      const accessToken = await signedInToken()
      const { apiURL } = await discover()
      return createCloudAPIClient(apiURL, { accessToken })
    },
    /** Forgets a sign-in the server no longer takes, so the next call asks for another. */
    async forget() {
      if (options.token) throw new Error('Atorie Cloud does not accept ATORIE_MCP_TOKEN')
      const refused = token
      token = null
      // One another process has made since is not the one refused.
      if (refused !== null && (await keptToken()) === refused) await rm(file, { force: true })
    }
  }
}

export type Account = ReturnType<typeof createAccount>
