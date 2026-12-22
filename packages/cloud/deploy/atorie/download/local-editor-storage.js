// Whether this browser uses the editor without an account, as the editor keeps it
// (`src/app/cloud-portal/site.ts`). Without storage, it asks again on the next visit.

const KEY = 'open-pencil:cloud-site-local'

export function choseLocalEditor() {
  try {
    return localStorage.getItem(KEY) === 'true'
  } catch (error) {
    console.warn('[Atorie] Could not read the choice of editor', error)
    return false
  }
}

export function chooseLocalEditor() {
  try {
    localStorage.setItem(KEY, 'true')
  } catch (error) {
    console.warn('[Atorie] Could not keep the choice of editor', error)
  }
}
