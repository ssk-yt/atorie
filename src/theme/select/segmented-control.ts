import { focusStyles } from '@open-pencil/theme'

const segmentedControlTheme = {
  slots: {
    // One strip with no gaps between items, so the selected one reads as a single filled segment.
    root: 'inline-flex items-center rounded bg-panel-field p-0.5',
    // Equal widths; only the selected item is filled, and hovering just brightens a label, so a
    // hovered item beside the selected one never joins it into one block.
    item: [
      'flex h-5 min-w-max flex-1 basis-0 cursor-pointer items-center justify-center gap-1 rounded-sm text-muted hover:text-surface data-[state=on]:bg-hover data-[state=on]:text-surface disabled:cursor-not-allowed disabled:opacity-50',
      focusStyles.ring
    ]
  },
  variants: {
    size: {
      sm: { item: 'px-1.5 text-2xs' },
      md: { item: 'px-2 text-2xs' },
      touch: { item: 'h-10 min-w-10 px-2 text-xs' }
    }
  },
  defaultVariants: {
    size: 'sm' as const
  }
}

export type SegmentedControlTheme = typeof segmentedControlTheme
export default segmentedControlTheme
