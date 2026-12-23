import type { CLIPlace, CLIStatus } from '#threads/protocol/hello/schema'
import { cliPlaceSchema } from '#threads/protocol/hello/schema'
import type { CLIName } from '#threads/protocol/schema'
import * as v from 'valibot'

import { cliStatus, type CLIExecutables } from './status'
import type { WSL, WSLCLI } from './wsl'

/*
 * Which of two CLIs a thread runs on where a computer may have both: Windows' own, or the one
 * inside WSL (fork, docs/03 §3.6). Windows' own when it is ready, else WSL's, unless the person
 * chose. A choice counts while the chosen one is there: one taken away since leaves the other.
 */

const chosenSchema = v.fallback(v.record(v.string(), v.optional(cliPlaceSchema)), {})
const SETTING = 'cliPlaces'

export interface PlacesOptions {
  executables?: CLIExecutables
  wsl?: WSL | null
  /** Where the person's choices are kept. */
  settings?: { get(key: string): unknown; set(key: string, value: unknown): void }
}

const ready = (status: CLIStatus) => status.found && status.loggedIn

export function createPlaces({ executables, wsl, settings }: PlacesOptions) {
  /** The CLI in WSL each was last found to run on, or null for the one here. */
  const inWSL = new Map<CLIName, WSLCLI | null>()
  let chosen = v.parse(chosenSchema, settings?.get(SETTING))

  const statusIn = async (cli: CLIName, there: WSLCLI): Promise<CLIStatus> => ({
    ...(await cliStatus(cli, executables, there)),
    place: 'wsl'
  })

  async function status(cli: CLIName): Promise<CLIStatus> {
    const wanted = chosen[cli]
    const picked = wanted === 'wsl' ? await wsl?.cli(cli) : null
    if (picked) {
      inWSL.set(cli, picked)
      return statusIn(cli, picked)
    }
    const here = await cliStatus(cli, executables)
    if (!ready(here) && !(wanted === 'here' && here.found)) {
      const there = await wsl?.cli(cli)
      const found = there ? await statusIn(cli, there) : null
      // One not ready in either place: Windows' own is the one to set up, when it is there.
      if (there && found && (ready(found) || !here.found)) {
        inWSL.set(cli, there)
        return found
      }
    }
    inWSL.set(cli, null)
    return here
  }

  return {
    status,
    /** The CLI in WSL that threads run on, or null when they run on the one here. */
    async at(cli: CLIName): Promise<WSLCLI | null> {
      if (!wsl) return null
      if (!inWSL.has(cli)) await status(cli)
      return inWSL.get(cli) ?? null
    },
    choose(cli: CLIName, place: CLIPlace) {
      chosen = { ...chosen, [cli]: place }
      settings?.set(SETTING, chosen)
      inWSL.delete(cli)
    },
    wsl: wsl ?? null
  }
}

export type Places = ReturnType<typeof createPlaces>
