import { describe, expect, test } from 'bun:test'

import { defineComponent, h } from 'vue'

import { createDeferred } from '@open-pencil/std/async'
import { createTestRenderer, hostNode } from '@open-pencil/test-support/vue/renderer'

import { useAutoRefresh, windowInFront } from '#vue/shared/refresh'

const renderer = createTestRenderer()

function mountRefresh(run: () => Promise<unknown>) {
  const holder: { current: ReturnType<typeof useAutoRefresh> | null } = { current: null }
  const app = renderer.createApp(
    defineComponent({
      setup() {
        holder.current = useAutoRefresh(run)
        return () => h('div')
      }
    })
  )
  app.mount(hostNode())
  const refresh = holder.current
  if (!refresh) throw new Error('useAutoRefresh did not initialize')
  return { refresh, unmount: () => app.unmount() }
}

describe('useAutoRefresh', () => {
  test('runs once more after the refresh under way when asked again meanwhile', async () => {
    const held = createDeferred<undefined>()
    let runs = 0
    const mounted = mountRefresh(() => {
      runs += 1
      return runs === 1 ? held.promise : Promise.resolve()
    })

    const first = mounted.refresh.refresh()
    expect(mounted.refresh.refresh()).toBe(first)
    void mounted.refresh.invalidate()
    void mounted.refresh.invalidate()
    held.resolve(undefined)
    // The queued run starts as the first one settles, once, however often it was asked for.
    await first
    expect(runs).toBe(2)
    mounted.unmount()
  })

  test('counts the window in front only while it is visible and focused', () => {
    const page = { visibilityState: 'visible', focused: false }
    const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get visibilityState() {
          return page.visibilityState
        },
        hasFocus: () => page.focused
      }
    })
    try {
      // Behind other windows, as the desktop app left open on Home is: no interval refresh.
      expect(windowInFront()).toBe(false)
      page.focused = true
      expect(windowInFront()).toBe(true)
      page.visibilityState = 'hidden'
      expect(windowInFront()).toBe(false)
    } finally {
      if (original) Object.defineProperty(globalThis, 'document', original)
      else Reflect.deleteProperty(globalThis, 'document')
    }
  })
})
