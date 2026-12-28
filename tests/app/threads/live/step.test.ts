import { describe, expect, test } from 'bun:test'

import { awaitStep, forgetStep, stepLost, THREADS_FULL, whenInStep } from '@/app/threads/live/step'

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
