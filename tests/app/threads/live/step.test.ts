import { describe, expect, jest, test } from 'bun:test'

import { asDouble } from '@open-pencil/test-support/doubles'

import { DATA_HANDLERS } from '@/app/threads/live/data-handlers'
import {
  awaitStep,
  followStep,
  forgetStep,
  isInStep,
  requireInStep,
  stepLost,
  THREADS_FULL,
  whenInStep
} from '@/app/threads/live/step'

describe('a message waiting for the threads to be in step', () => {
  test('goes at once when they are, and as soon as they are again', async () => {
    await whenInStep('step-doc', 1)
    awaitStep('step-doc')
    let gone = false
    const waited = whenInStep('step-doc', 1_000).then(() => {
      gone = true
      return undefined
    })
    await Bun.sleep(5)
    expect(gone).toBe(false)
    forgetStep('step-doc')
    await waited
    expect(gone).toBe(true)
  })

  test('is given back, with words for the person, when they stay out of step', async () => {
    awaitStep('step-lost')
    await expect(whenInStep('step-lost', 5)).rejects.toThrow('Cloud と同期できていません')
    forgetStep('step-lost')
  })

  test('goes on alone when the room stays out of reach', async () => {
    awaitStep('step-alone', 20)
    expect(() => requireInStep('step-alone')).toThrow()
    await whenInStep('step-alone', 1_000)
    requireInStep('step-alone')
    // Alone is not in step: nobody's silence counts, so no thread is taken over.
    expect(isInStep('step-alone')).toBe(false)
    expect(
      await DATA_HANDLERS['data.peer.silence']({ documentId: 'step-alone', peer: 'p_other' })
    ).toEqual({ silentMs: 0 })
    forgetStep('step-alone')
    expect(isInStep('step-alone')).toBe(true)
  })

  test('goes on alone again after a sleep while the room stays out of reach', async () => {
    jest.useFakeTimers()
    try {
      let told = 0
      awaitStep('step-slept', 20)
      // Out of step all along, the link has nothing to say as it asks the room again.
      const link = { onStep: () => () => undefined, resync: () => undefined }
      const stop = followStep('step-slept', asDouble(link), () => {
        told += 1
      })
      jest.advanceTimersByTime(20)
      expect(told).toBe(1)
      jest.setSystemTime(Date.now() + 60_000)
      expect(() => requireInStep('step-slept')).toThrow()
      jest.advanceTimersByTime(10_000)
      expect(told).toBe(2)
      requireInStep('step-slept')
      stop()
    } finally {
      jest.useRealTimers()
    }
  })

  test('tells the Companion when the page goes on alone, and again once in step', async () => {
    let hear: (inStep: boolean) => void = () => undefined
    let told = 0
    awaitStep('step-back', 20)
    const link = {
      onStep(listener: typeof hear) {
        hear = listener
        return () => undefined
      }
    }
    const stop = followStep('step-back', asDouble(link), () => {
      told += 1
    })
    await whenInStep('step-back', 1_000)
    expect(told).toBe(1)
    hear(true)
    expect(told).toBe(2)
    expect(isInStep('step-back')).toBe(true)
    stop()
  })

  test('is given back at once, with the reason, when the room is full', async () => {
    awaitStep('step-full')
    const waited = whenInStep('step-full', 60_000)
    stepLost('step-full')
    await expect(waited).rejects.toThrow(THREADS_FULL)
    await expect(whenInStep('step-full', 60_000)).rejects.toThrow(THREADS_FULL)
    forgetStep('step-full')
    await whenInStep('step-full', 1)
  })
})
