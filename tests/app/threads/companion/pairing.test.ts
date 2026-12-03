import { afterEach, describe, expect, test } from 'bun:test'

import {
  editorStartsMCP,
  forgetPairedCompanion,
  pairedCompanion,
  pairWithDesktopCompanion
} from '@/app/threads/companion/pairing'

const TOKEN = '0123456789abcdef'.repeat(4)

/** The desktop app, or a browser, with what the Companion kept on this machine. */
function app(kept: unknown, inApp = true) {
  return { inApp: () => inApp, keptPairing: async () => kept }
}

afterEach(() => forgetPairedCompanion())

describe('the desktop app pairs with the Companion this machine ran (fork)', () => {
  test('it takes the token the Companion keeps', async () => {
    await pairWithDesktopCompanion(app({ port: 28491, token: TOKEN }))
    expect(pairedCompanion()).toEqual({ port: 28491, token: TOKEN })
  })

  test('nothing is paired while no Companion has run, or with what is not a pairing', async () => {
    await pairWithDesktopCompanion(app(null))
    expect(pairedCompanion()).toBeNull()
    await pairWithDesktopCompanion(app({ port: 28491, token: 'short' }))
    expect(pairedCompanion()).toBeNull()
  })

  test('a browser does not ask', async () => {
    await pairWithDesktopCompanion(app({ port: 28491, token: TOKEN }, false))
    expect(pairedCompanion()).toBeNull()
  })

  test("only the development server's editor edits through a server of its own", () => {
    // Tests run outside the development server, as the desktop app and the web do.
    expect(editorStartsMCP()).toBeFalsy()
  })
})
