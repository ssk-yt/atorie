// Whether this browser uses the editor without an account, as the editor keeps it
// (`src/app/cloud-portal/site.ts`). Without storage, it is not known.

const KEY = 'open-pencil:cloud-site-local'

export function choseLocalEditor() {
  try {
    return localStorage.getItem(KEY) === 'true'
  } catch (error) {
    console.warn('[Atorie] Could not read the choice of editor', error)
    return false
  }
}
