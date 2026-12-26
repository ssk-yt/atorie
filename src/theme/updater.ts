/** The update dialog over the dimmed app (fork, docs/07 §9.1). */
export default {
  slots: {
    overlay: 'bg-black/60',
    content: 'w-[min(30rem,94vw)]',
    main: 'flex min-h-0 flex-col gap-4 p-5',
    header: 'flex shrink-0 items-center gap-3.5',
    icon: 'size-12 shrink-0',
    heading: 'flex min-w-0 flex-1 flex-col gap-1',
    title: 'text-base font-bold text-surface',
    subtitle: 'text-xs text-muted',
    notes: [
      'max-h-[min(20rem,50vh)] min-h-0 overflow-y-auto rounded-lg border border-border bg-input p-3.5 text-xs leading-5 select-text',
      '[&_h3]:mt-3.5 [&_h3]:mb-1.5 [&_h3]:text-2xs [&_h3]:font-bold [&_h3]:text-muted [&_h3:first-child]:mt-0',
      '[&_ul]:my-0 [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-1.5 [&_ul]:ps-3.5 [&_li]:m-0 [&_li]:p-0 [&_li]:marker:text-muted'
    ],
    empty: 'text-muted',
    footer: 'items-center px-5',
    progress: 'flex min-w-0 flex-1 flex-col gap-2 text-2xs',
    amount: 'flex items-baseline justify-between gap-2 text-surface tabular-nums',
    percent: 'text-muted'
  }
} as const
