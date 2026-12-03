import { focusStyles } from '@open-pencil/theme'

/** The button beside the tabs that names an update the app found (fork, docs/07 §9.1). */
const tabUpdateTheme = {
  slots: {
    root: [
      'ms-auto me-2 flex h-6 shrink-0 cursor-pointer touch-manipulation items-center gap-1 self-center rounded px-2 text-2xs font-medium bg-accent/15 text-accent transition-colors select-none hover:bg-accent/25',
      focusStyles.ring
    ],
    icon: 'size-3.5 shrink-0'
  }
}

export default tabUpdateTheme
