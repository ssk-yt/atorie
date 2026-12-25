import { describe, expect, test } from 'bun:test'
import { totalmem } from 'node:os'

import { availableMemory, macAvailableMemory } from '#threads/threads/memory'
import { MEMORY_FLOOR_BYTES } from '#threads/threads/scheduler'

const GB = 1024 ** 3

describe('the memory a new run may have (02 §2.2)', () => {
  test('is the share macOS says is left, not its empty pages', () => {
    expect(macAvailableMemory(() => '45\n', 16 * GB)).toBeCloseTo(7.2 * GB, -3)
    // Truly short: the run waits, as on any machine.
    expect(macAvailableMemory(() => '3\n', 16 * GB)).toBeLessThan(MEMORY_FLOOR_BYTES)
  })

  test('holds nothing back when macOS does not say', () => {
    expect(macAvailableMemory(() => '', 16 * GB)).toBe(Infinity)
    expect(
      macAvailableMemory(() => {
        throw new Error('no such sysctl')
      }, 16 * GB)
    ).toBe(Infinity)
  })

  // On a Mac runner too, where the real `sysctl` answers (`fork-desktop.yml`).
  test('is an amount this machine has', () => {
    const available = availableMemory()
    expect(available).toBeGreaterThan(0)
    expect(available).toBeLessThanOrEqual(totalmem())
  })
})
