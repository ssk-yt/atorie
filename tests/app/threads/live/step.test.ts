import { describe, expect, test } from 'bun:test'

import { awaitStep, forgetStep, whenInStep } from '@/app/threads/live/step'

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
})
