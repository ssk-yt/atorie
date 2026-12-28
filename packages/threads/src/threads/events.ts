import type { CLIName, ThreadNotification } from '#threads/protocol/schema'
import type { RateLimitReport } from '#threads/runners/types'
import type { ThreadsStore } from '#threads/store/db'

/**
 * Keeps a notification in the event log and returns its number, or undefined for one that is
 * not kept: streamed text, and what belongs to no document.
 */
export function keep(store: ThreadsStore, notification: ThreadNotification): number | undefined {
  if (
    notification.method === 'message.delta' ||
    notification.method === 'tool.input' ||
    notification.method === 'rateLimit'
  )
    return undefined
  const { params } = notification
  if (notification.method === 'permission.request')
    store.permissions.requested({
      requestId: notification.params.requestId,
      threadId: notification.params.threadId,
      toolName: notification.params.toolName,
      input: notification.params.input
    })
  if (notification.method === 'permission.resolved') {
    const { requestId, behavior, by, remember } = notification.params
    store.permissions.answered(requestId, by === 'timeout' ? 'timeout' : behavior, remember)
  }
  return store.events.add(params.documentId, params.threadId, notification.method, params)
}

/** A usage limit as the `rateLimit` notification carries it (03 §2.6). */
export function rateLimitParams(cli: CLIName, report: RateLimitReport) {
  const params: Extract<ThreadNotification, { method: 'rateLimit' }>['params'] = {
    cli,
    window: report.window,
    status: report.status
  }
  if (report.utilization !== undefined) params.utilization = report.utilization
  if (report.resetsAt !== undefined) params.resetsAt = new Date(report.resetsAt).toISOString()
  return params
}
