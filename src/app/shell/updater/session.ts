import { invoke } from '@tauri-apps/api/core'
import { relaunch } from '@tauri-apps/plugin-process'
import type { DownloadEvent } from '@tauri-apps/plugin-updater'
import { shallowRef, type ShallowRef } from 'vue'

import { errorMessage } from '@open-pencil/std/errors'

import { stopMCPRuntime } from '@/app/automation/mcp/runtime'
import { confirmAppExit } from '@/app/document/close/exit'

import type { UpdateFailureStep } from './messages'
import type { DownloadProgress } from './progress'

export interface ReleaseInfo {
  version: string
  currentVersion: string
  /** The release's `CHANGELOG.md` section, as Markdown. */
  notes: string
}

export type UpdaterState =
  | { status: 'available'; release: ReleaseInfo }
  | { status: 'downloading'; release: ReleaseInfo; progress: DownloadProgress }
  | { status: 'installing'; release: ReleaseInfo }
  /** Installed on disk (macOS and Linux); it runs once the app restarts. */
  | { status: 'installed'; release: ReleaseInfo }
  | { status: 'failed'; step: UpdateStep; release: ReleaseInfo; error: string }

/** What the dialog does, each of which can fail; the check comes before it. */
type UpdateStep = Exclude<UpdateFailureStep, 'check'>

/** The slice of a Tauri `Update` the dialog uses. */
export interface PendingUpdate {
  version: string
  currentVersion: string
  body?: string
  download(onEvent: (event: DownloadEvent) => void): Promise<void>
  install(): Promise<void>
  close(): Promise<void>
}

export interface UpdaterBackend {
  /** Asks about unsaved documents, as Quit does; true once they may close. */
  confirmRestart(): Promise<boolean>
  relaunch(): Promise<void>
  /** Windows installers quit the app themselves, so documents must close before installing. */
  installQuitsApp: boolean
}

/**
 * The update dialog's state and steps (fork, docs/07 §9.1): it opens over the editor with an update a
 * check found, so it never checks by itself.
 */
export interface UpdaterSession {
  /** What the dialog shows, or null while it is closed. */
  state: ShallowRef<UpdaterState | null>
  /** Opens the dialog with an update, releasing it instead when one is already shown. */
  offer(update: PendingUpdate): Promise<void>
  /** Downloads and installs the update, then restarts into it. */
  install(): Promise<void>
  /** Stops showing the download; it keeps running and a later install reuses it. */
  cancel(): void
  restart(): Promise<void>
  /** Repeats the step that failed. */
  retry(): Promise<void>
  /** Closes the dialog, unless an update is on its way. */
  dismiss(): Promise<void>
}

interface Download {
  done: Promise<void>
  progress: DownloadProgress
}

export function createUpdaterSession(backend: UpdaterBackend): UpdaterSession {
  const state = shallowRef<UpdaterState | null>(null)
  let pending: PendingUpdate | null = null
  // Tauri cannot abort a download, so cancelling only detaches the dialog from it.
  let download: Download | null = null
  let attachedTo: Download | null = null

  async function release() {
    const update = pending
    pending = null
    download = null
    attachedTo = null
    await update?.close()
  }

  async function offer(update: PendingUpdate) {
    if (state.value) {
      await update.close()
      return
    }
    pending = update
    state.value = { status: 'available', release: releaseInfo(update) }
  }

  function startDownload(update: PendingUpdate): Download {
    const progress: DownloadProgress = { downloaded: 0 }
    const info = releaseInfo(update)
    const current: Download = {
      progress,
      done: update.download((event) => {
        if (event.event === 'Started') progress.total = event.data.contentLength
        else if (event.event === 'Progress') progress.downloaded += event.data.chunkLength
        else return
        if (attachedTo === current) {
          state.value = { status: 'downloading', release: info, progress: { ...progress } }
        }
      })
    }
    // A failed download is never reused; the next install starts another.
    current.done.catch(() => {
      if (download === current) download = null
    })
    return current
  }

  // A function, so the check reads the current value after an await.
  function isAttached(target: Download): boolean {
    return attachedTo === target
  }

  async function install() {
    const update = pending
    const current = state.value
    if (!update || (current?.status !== 'available' && current?.status !== 'failed')) return
    const info = releaseInfo(update)

    download ??= startDownload(update)
    const active = download
    attachedTo = active
    state.value = { status: 'downloading', release: info, progress: { ...active.progress } }

    try {
      await active.done
    } catch (error) {
      if (isAttached(active)) {
        attachedTo = null
        state.value = {
          status: 'failed',
          step: 'download',
          release: info,
          error: errorMessage(error)
        }
      }
      return
    }
    if (!isAttached(active)) return

    if (backend.installQuitsApp) {
      // The installer quits the app, so the documents must agree to close first.
      let approved: boolean
      try {
        approved = await backend.confirmRestart()
      } catch (error) {
        if (isAttached(active)) {
          state.value = {
            status: 'failed',
            step: 'install',
            release: info,
            error: errorMessage(error)
          }
        }
        attachedTo = null
        return
      }
      // Cancel or Later while the editor was asking wins over a late approval.
      if (!isAttached(active)) return
      if (!approved) {
        attachedTo = null
        state.value = { status: 'available', release: info }
        return
      }
    }
    attachedTo = null

    state.value = { status: 'installing', release: info }
    try {
      await update.install()
    } catch (error) {
      download = null
      state.value = { status: 'failed', step: 'install', release: info, error: errorMessage(error) }
      return
    }
    state.value = { status: 'installed', release: info }
    await restart()
  }

  function cancel() {
    const current = state.value
    if (current?.status !== 'downloading') return
    attachedTo = null
    state.value = { status: 'available', release: current.release }
  }

  let restarting = false

  async function restart() {
    const current = state.value
    if (current?.status !== 'installed' || restarting) return
    restarting = true
    try {
      if (!(await backend.confirmRestart())) return
      await backend.relaunch()
    } catch (error) {
      state.value = {
        status: 'failed',
        step: 'restart',
        release: current.release,
        error: errorMessage(error)
      }
    } finally {
      restarting = false
    }
  }

  async function retry() {
    const current = state.value
    if (current?.status !== 'failed') return
    if (current.step === 'restart') {
      state.value = { status: 'installed', release: current.release }
      return restart()
    }
    return install()
  }

  async function dismiss() {
    const status = state.value?.status
    if (status === 'downloading' || status === 'installing') return
    state.value = null
    await release()
  }

  return { state, offer, install, cancel, restart, retry, dismiss }
}

function releaseInfo(update: PendingUpdate): ReleaseInfo {
  return {
    version: update.version,
    currentVersion: update.currentVersion,
    notes: update.body?.trim() ?? ''
  }
}

export function createTauriUpdaterBackend(): UpdaterBackend {
  const installQuitsApp = navigator.userAgent.includes('Windows')
  return {
    async confirmRestart() {
      const approved = await confirmAppExit()
      // Fork (docs/07 §9.1): the installer writes over the Companion the app carries, which it
      // cannot while that runs; builds that carry none have nothing to stop.
      if (approved && installQuitsApp) {
        // The local MCP server runs from the same file.
        await stopMCPRuntime()
        await invoke('stop_carried_companion').catch(() => undefined)
      }
      return approved
    },
    async relaunch() {
      await relaunch()
    },
    installQuitsApp
  }
}
