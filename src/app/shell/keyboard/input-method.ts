import { isCanvasTextInput } from '@open-pencil/vue/canvas/text-edit'

/** What an input method sends as the key code of a key it took for itself. */
const TAKEN_KEY_CODE = 229
/** The keys that confirm or drop what is being composed, and mean something else to a field. */
const TAKEN_KEYS: ReadonlySet<string> = new Set(['Enter', 'Escape'])

/**
 * Whether a key belongs to the input method (Japanese before it is confirmed) rather than to the
 * field. WebKit, which the Mac app runs on, ends the composition before it sends the Enter that
 * confirmed it: `isComposing` is false by then, and only the key code still tells.
 */
export function isInputMethodKey(
  event: Pick<KeyboardEvent, 'key' | 'isComposing' | 'keyCode'>
): boolean {
  return TAKEN_KEYS.has(event.key) && (event.isComposing || event.keyCode === TAKEN_KEY_CODE)
}

/**
 * Keeps such a key from every field and shortcut (fork), so confirming a word neither sends a
 * message nor ends a rename. The canvas's text tool follows its composition by itself. Listens
 * before anything else does, so it is called as the app starts.
 */
export function keepInputMethodKeys(target: Window = window): void {
  target.addEventListener(
    'keydown',
    (event) => {
      if (event.target instanceof Element && isCanvasTextInput(event.target)) return
      if (isInputMethodKey(event)) event.stopImmediatePropagation()
    },
    { capture: true }
  )
}
