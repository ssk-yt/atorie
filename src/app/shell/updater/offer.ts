import { shallowRef } from 'vue'

/** A version of the web app that is installed and waiting for the person to take it. */
export type WebUpdate = {
  /** Its version, once the server has said; null until then, or when it cannot be read. */
  version: string | null
  /** Asks about unsaved documents, then reloads into it. */
  take: () => void
}

/** Fork: the web app's counterpart of `availableUpdate`, for the button beside the tabs. */
export const webUpdate = shallowRef<WebUpdate | null>(null)
