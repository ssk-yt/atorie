import { describe, expect, test } from 'bun:test'

import { zoomsPage } from '@/app/shell/wheel/zoom-keys'

const press = (key: string, held: { ctrlKey?: boolean; metaKey?: boolean } = {}) => ({
  key,
  ctrlKey: held.ctrlKey ?? false,
  metaKey: held.metaKey ?? false
})

describe('the desktop app keeps its page at its size (fork)', () => {
  test('Ctrl or Cmd with plus, minus or zero would zoom the page', () => {
    for (const key of ['=', '+', '-', '_', '0']) {
      expect(zoomsPage(press(key, { ctrlKey: true }))).toBe(true)
      expect(zoomsPage(press(key, { metaKey: true }))).toBe(true)
    }
  })

  test('the same keys alone, and other shortcuts, are left to the page', () => {
    expect(zoomsPage(press('='))).toBe(false)
    expect(zoomsPage(press('-'))).toBe(false)
    expect(zoomsPage(press('z', { ctrlKey: true }))).toBe(false)
    expect(zoomsPage(press('1', { ctrlKey: true }))).toBe(false)
  })
})
