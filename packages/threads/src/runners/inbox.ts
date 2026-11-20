/**
 * Messages for a CLI that reads them as they come (the Agent SDK's streaming input): items pushed
 * before anyone reads wait, and reading waits for the next push until the inbox is closed.
 */
export function createInbox<T>() {
  const items: T[] = []
  let wake: (() => void) | null = null
  let closed = false
  const waitForPush = () =>
    new Promise<void>((resolve) => {
      wake = resolve
    })
  const notify = () => {
    wake?.()
    wake = null
  }
  return {
    push(item: T) {
      if (closed) return
      items.push(item)
      notify()
    },
    close() {
      closed = true
      notify()
    },
    async *read(): AsyncGenerator<T> {
      while (true) {
        const next = items.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        if (closed) return
        await waitForPush()
      }
    }
  }
}
