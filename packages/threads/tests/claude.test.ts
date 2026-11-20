import { describe, expect, test } from 'bun:test'

import { rateLimitsOf } from '#threads/runners/claude'

describe('Claude Code usage limits', () => {
  test('every window the event carries, with its use, in milliseconds', () => {
    const reports = rateLimitsOf({
      type: 'rate_limit_event',
      uuid: '00000000-0000-4000-8000-000000000000',
      session_id: 's',
      rate_limit_info: Object.assign(
        { status: 'allowed' as const, resetsAt: 1000, rateLimitType: 'five_hour' as const },
        {
          unifiedWindows: {
            five_hour: { utilization: 0.08, resetsAt: 1000, status: 'allowed' },
            seven_day: { utilization: 0.46, resetsAt: 2000, status: 'allowed' },
            overage: { utilization: 0.1 }
          }
        }
      )
    })
    expect(reports).toEqual([
      { window: '5h', status: 'allowed', utilization: 0.08, resetsAt: 1_000_000 },
      { window: '7d', status: 'allowed', utilization: 0.46, resetsAt: 2_000_000 }
    ])
  })

  test('only the typed fields, from a CLI that sends no windows', () => {
    const reports = rateLimitsOf({
      type: 'rate_limit_event',
      uuid: '00000000-0000-4000-8000-000000000000',
      session_id: 's',
      rate_limit_info: { status: 'rejected', resetsAt: 5, rateLimitType: 'seven_day_opus' }
    })
    expect(reports).toEqual([{ window: '7d:opus', status: 'rejected', resetsAt: 5000 }])
  })
})
