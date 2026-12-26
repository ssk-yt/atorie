import { formatBytes, progressPercent } from '@/components/ui/feedback/progress'

import type { UpdaterMessages } from './messages'

export interface DownloadProgress {
  downloaded: number
  total?: number
}

/** How far a download is: its percentage, or what arrived when the server names no size. */
export function downloadProgressLabel(
  messages: UpdaterMessages,
  { downloaded, total }: DownloadProgress
): string {
  const percent = total ? progressPercent({ value: downloaded, max: total }) : null
  if (percent !== null) return `${percent}%`
  return messages.downloadProgressUnknown({ downloaded: formatBytes(downloaded) })
}
