import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'

import { createDeferred } from '@open-pencil/std/async'
import { useI18n } from '@open-pencil/vue/i18n'

import {
  appPreferences,
  DEFAULT_APP_PREFERENCES,
  updateStartupUpdateCheck,
  updateUpdateChannel
} from '@/app/settings/preferences/store'
import { toast } from '@/app/shell/ui'
import {
  availableUpdate,
  checkForAppUpdate,
  offeredUpdate,
  resetStartupUpdateCheckForTests,
  scheduleStartupUpdateCheck,
  STARTUP_UPDATE_CHECK_DELAY_MS,
  UPDATE_RECHECK_MS
} from '@/app/shell/updater/check'

import { clearTauriMocks, mockTauriIPC } from '#tests/helpers/tauri/mocks'

const { updates: messages } = useI18n()

const AVAILABLE_UPDATE = {
  rid: 9,
  currentVersion: '0.11.8',
  version: '0.11.9',
  date: null,
  body: '### Fixed\n\n- Release notes',
  rawJson: '{}'
}

function restorePreferences(): void {
  appPreferences.value = structuredClone(DEFAULT_APP_PREFERENCES)
}

beforeEach(() => {
  restorePreferences()
  resetStartupUpdateCheckForTests()
})

afterEach(async () => {
  jest.useRealTimers()
  if ('window' in globalThis) {
    Reflect.deleteProperty(globalThis.window, '__OPENPENCIL_DESKTOP_CAPABILITIES__')
  }
  await clearTauriMocks()
  for (const entry of toast.toasts.value) toast.remove(entry.id)
  restorePreferences()
  resetStartupUpdateCheckForTests()
})

describe('checkForAppUpdate', () => {
  test('does nothing in a package that turns self-update off', async () => {
    const calls: string[] = []
    await mockTauriIPC((cmd) => {
      calls.push(cmd)
      return AVAILABLE_UPDATE
    })
    Object.defineProperty(window, '__OPENPENCIL_DESKTOP_CAPABILITIES__', {
      value: Object.freeze({ selfUpdate: false, hostProcesses: true }),
      configurable: true
    })

    await checkForAppUpdate({ messages })

    expect(calls).toEqual([])
    expect(toast.toasts.value).toEqual([])
  })

  test('asks the channel the preference names, or the installed build’s', async () => {
    const asked: unknown[] = []
    await mockTauriIPC((cmd, args) => {
      if (cmd === 'check_for_update') asked.push(args)
      return null
    })

    await checkForAppUpdate({ silent: true, messages })
    updateUpdateChannel('nightly')
    await checkForAppUpdate({ silent: true, messages })

    // Tests run as 0.0.0-test, a stable-channel build.
    expect(asked).toEqual([{ channel: 'stable' }, { channel: 'nightly' }])
  })

  test('returns quietly when no update is available', async () => {
    const calls: string[] = []
    await mockTauriIPC((cmd) => {
      calls.push(cmd)
      return null
    })

    await checkForAppUpdate({ silent: true, messages })

    expect(calls).toEqual(['check_for_update'])
    expect(toast.toasts.value).toEqual([])
  })

  test('says the app is up to date when asked from the menu', async () => {
    await mockTauriIPC(() => null)

    await checkForAppUpdate({ messages })

    expect(toast.toasts.value.map((entry) => entry.message)).toEqual([messages.value.upToDate])
  })

  test('shows the answer to Check for Updates asked while the launch check runs', async () => {
    const { promise: pending, resolve: answer } = createDeferred<null>()
    let asked = 0
    await mockTauriIPC((cmd) => {
      if (cmd !== 'check_for_update') return null
      asked += 1
      return pending
    })

    const launch = checkForAppUpdate({ silent: true, messages })
    const menu = checkForAppUpdate({ messages })
    answer(null)
    await Promise.all([launch, menu])

    expect(asked).toBe(1)
    expect(toast.toasts.value.map((entry) => entry.message)).toEqual([messages.value.upToDate])
  })

  test('opens the update dialog for an update asked for from the menu (fork)', async () => {
    const calls: string[] = []
    await mockTauriIPC((cmd) => {
      calls.push(cmd)
      return cmd === 'check_for_update' ? AVAILABLE_UPDATE : null
    })

    await checkForAppUpdate({ messages })

    expect(offeredUpdate.value).toMatchObject({
      version: '0.11.9',
      currentVersion: '0.11.8',
      body: AVAILABLE_UPDATE.body
    })
    // The dialog installs with this handle.
    expect(calls).toEqual(['check_for_update'])
  })

  test('a check nobody asked for names the update beside the tabs, without the dialog (fork)', async () => {
    const calls: string[] = []
    let answer: typeof AVAILABLE_UPDATE | null = AVAILABLE_UPDATE
    await mockTauriIPC((cmd) => {
      calls.push(cmd)
      if (cmd === 'check_for_update') return answer
      return null
    })

    await checkForAppUpdate({ silent: true, messages })
    expect(availableUpdate.value).toBe('0.11.9')
    expect(offeredUpdate.value).toBeNull()
    expect(calls).toContain('plugin:resources|close')

    // Switched to another channel with nothing to offer, the button goes.
    answer = null
    await checkForAppUpdate({ silent: true, messages })
    expect(availableUpdate.value).toBeNull()
  })

  test('reports a failed check from the menu', async () => {
    await mockTauriIPC((cmd) => {
      if (cmd === 'check_for_update') throw new Error('offline')
      return null
    })

    await checkForAppUpdate({ messages })

    expect(toast.toasts.value.map((entry) => entry.message)).toEqual([
      messages.value.checkFailed({ error: 'offline' })
    ])
  })
})

describe('scheduleStartupUpdateCheck', () => {
  test('checks silently once the launch delay has passed', async () => {
    const calls: string[] = []
    await mockTauriIPC((cmd) => {
      calls.push(cmd)
      return null
    })
    jest.useFakeTimers()

    const pending = scheduleStartupUpdateCheck(messages)
    jest.advanceTimersByTime(STARTUP_UPDATE_CHECK_DELAY_MS - 1)
    await Promise.resolve()
    expect(calls).toEqual([])

    jest.advanceTimersByTime(1)
    await pending
    expect(calls).toEqual(['check_for_update'])
    expect(toast.toasts.value).toEqual([])
  })

  test('skips the request when startup checks are turned off before it runs', async () => {
    const calls: string[] = []
    await mockTauriIPC((cmd) => {
      calls.push(cmd)
      return null
    })
    jest.useFakeTimers()

    const pending = scheduleStartupUpdateCheck(messages)
    updateStartupUpdateCheck(false)
    jest.advanceTimersByTime(STARTUP_UPDATE_CHECK_DELAY_MS)
    await pending

    expect(calls).toEqual([])
  })

  test('still checks from the menu when startup checks are off', async () => {
    const calls: string[] = []
    await mockTauriIPC((cmd) => {
      calls.push(cmd)
      return null
    })
    updateStartupUpdateCheck(false)

    await checkForAppUpdate({ messages })

    expect(calls).toEqual(['check_for_update'])
    expect(toast.toasts.value.map((entry) => entry.message)).toEqual([messages.value.upToDate])
  })

  test('opens the update dialog at launch, not from the hourly checks (fork)', async () => {
    await mockTauriIPC((cmd) => (cmd === 'check_for_update' ? AVAILABLE_UPDATE : null))
    jest.useFakeTimers()

    const pending = scheduleStartupUpdateCheck(messages)
    jest.advanceTimersByTime(STARTUP_UPDATE_CHECK_DELAY_MS)
    await pending
    expect(offeredUpdate.value?.version).toBe('0.11.9')

    offeredUpdate.value = null
    availableUpdate.value = null
    jest.advanceTimersByTime(UPDATE_RECHECK_MS)
    jest.useRealTimers()
    // Joins the hourly check, should it still run.
    await checkForAppUpdate({ silent: true, messages })
    expect(availableUpdate.value).toBe('0.11.9')
    expect(offeredUpdate.value).toBeNull()
  })

  test('leaves an update found at launch to the button while something else is open (fork)', async () => {
    await mockTauriIPC((cmd) => (cmd === 'check_for_update' ? AVAILABLE_UPDATE : null))
    jest.useFakeTimers()

    const pending = scheduleStartupUpdateCheck(messages, () => false)
    jest.advanceTimersByTime(STARTUP_UPDATE_CHECK_DELAY_MS)
    await pending

    expect(offeredUpdate.value).toBeNull()
    expect(availableUpdate.value).toBe('0.11.9')
  })

  test('looks again every hour while the app stays open (fork)', async () => {
    const calls: string[] = []
    await mockTauriIPC((cmd) => {
      calls.push(cmd)
      return null
    })
    jest.useFakeTimers()

    const pending = scheduleStartupUpdateCheck(messages)
    jest.advanceTimersByTime(STARTUP_UPDATE_CHECK_DELAY_MS)
    await pending
    expect(calls).toEqual(['check_for_update'])

    jest.advanceTimersByTime(UPDATE_RECHECK_MS)
    await Promise.resolve()
    expect(calls).toEqual(['check_for_update', 'check_for_update'])

    // Turned off, the hourly look stops too; the menu still checks.
    updateStartupUpdateCheck(false)
    jest.advanceTimersByTime(UPDATE_RECHECK_MS)
    await Promise.resolve()
    expect(calls).toHaveLength(2)
  })
})
