import { promiseTimeout, useIntervalFn, type Pausable } from '@vueuse/core'
import { shallowRef, type Ref } from 'vue'

import { errorMessage } from '@open-pencil/std/errors'

import { appPreferences } from '@/app/settings/preferences/store'
import { toast } from '@/app/shell/ui'
import { canSelfUpdate } from '@/app/tauri/capabilities'

import { resolveUpdateChannel } from './channel'
import { checkUpdateChannel } from './feed'
import { updateFailureText, type UpdaterMessages } from './messages'
import type { PendingUpdate } from './session'

export const STARTUP_UPDATE_CHECK_DELAY_MS = 2500
/** How often an open app looks again after the launch check (fork): it can stay open for days. */
export const UPDATE_RECHECK_MS = 60 * 60 * 1000

/**
 * The version the last check found, or null (fork, docs/07 §9.1): a button beside the tabs names it, and
 * opens the update dialog. Of the checks nobody asked for, only the one at launch opens the dialog
 * by itself; one that finds an update while the person works leaves it to the button.
 */
export const availableUpdate = shallowRef<string | null>(null)

/** An update for the dialog to open with, until `UpdateDialogHost` takes it. */
export const offeredUpdate = shallowRef<PendingUpdate | null>(null)

interface UpdateCheckOptions {
  silent?: boolean
  /** Whether a silent check may open the dialog, asked once it found an update. */
  mayOffer?: () => boolean
  messages: Ref<UpdaterMessages>
}

let startupCheckStarted = false
let rechecks: Pausable | undefined
let updateCheckInFlight: Promise<void> | null = null
/** Whether the check in flight shows its outcome: one the person asked for joined it. */
let reportInFlight = false

export async function checkForAppUpdate(options: UpdateCheckOptions) {
  // Off in the browser and in packages whose store delivers updates.
  if (!canSelfUpdate()) return
  const { silent = false, mayOffer = () => false, messages } = options
  // A Check for Updates while the launch check runs shares its answer and still shows it.
  if (!silent) reportInFlight = true
  if (updateCheckInFlight) return updateCheckInFlight

  updateCheckInFlight = runUpdateCheck(messages, mayOffer).finally(() => {
    updateCheckInFlight = null
    reportInFlight = false
  })
  return updateCheckInFlight
}

/**
 * Checks shortly after launch, opening the dialog with an update unless `mayOffer` says something
 * else is open, and quietly every hour after.
 */
export async function scheduleStartupUpdateCheck(
  messages: Ref<UpdaterMessages>,
  mayOffer: () => boolean = () => true
): Promise<void> {
  if (startupCheckStarted || !canSelfUpdate()) return
  startupCheckStarted = true
  await promiseTimeout(STARTUP_UPDATE_CHECK_DELAY_MS)
  // Read after the delay so a switch flipped during it still skips the request.
  // Check for Updates calls checkForAppUpdate and does not look at this preference.
  const checkQuietly = async (options: Pick<UpdateCheckOptions, 'mayOffer'> = {}) => {
    if (appPreferences.value.updates.checkOnStartup) {
      await checkForAppUpdate({ silent: true, messages, ...options })
    }
  }
  rechecks = useIntervalFn(() => void checkQuietly(), UPDATE_RECHECK_MS, { immediate: false })
  rechecks.resume()
  await checkQuietly({ mayOffer })
}

/** Lets tests schedule the launch check more than once. */
export function resetStartupUpdateCheckForTests(): void {
  startupCheckStarted = false
  rechecks?.pause()
  rechecks = undefined
  availableUpdate.value = null
  offeredUpdate.value = null
}

async function runUpdateCheck(messages: Ref<UpdaterMessages>, mayOffer: () => boolean) {
  try {
    const update = await checkUpdateChannel(
      resolveUpdateChannel(appPreferences.value.updates.channel)
    )
    if (!update) {
      availableUpdate.value = null
      if (reportInFlight) toast.info(messages.value.upToDate)
      return
    }
    availableUpdate.value = update.version
    if (reportInFlight || mayOffer()) offeredUpdate.value = update
    else await update.close()
  } catch (error) {
    if (reportInFlight) {
      const message = errorMessage(error)
      toast.warning(updateFailureText(messages.value, 'check', message))
    }
  }
}
