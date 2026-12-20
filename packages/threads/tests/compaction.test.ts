import { describe, expect, test } from 'bun:test'

import { COMPACTING, isCompactBoundary } from '#threads/protocol/compaction'
import type { TranscriptLine } from '#threads/protocol/schema'
import { carriedBytes } from '#threads/threads/lines'

import { AGENT, DOC, ID, settle, setup } from './harness'

const LONG = 'x'.repeat(5000)
/** Kept up between turns, as a real one is. */
const grace = { visible: 60_000, hidden: 60_000, closed: 60_000 }
const extra = { compactOverBytes: 6000, grace }

const create = (service: ReturnType<typeof setup>['service'], text: string) =>
  service.create({
    documentId: DOC,
    id: ID,
    agent: AGENT.id,
    anchors: [],
    origin: { kind: 'user', by: 'sskyt' },
    title: 'long',
    author: 'sskyt',
    firstMessage: { text }
  })

const send = (service: ReturnType<typeof setup>['service'], text: string) =>
  service.send({ documentId: DOC, id: ID, author: 'sskyt', message: { text } })

async function until(check: () => boolean) {
  while (!check())
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 2)
    })
}

type Told = ReturnType<typeof setup>['notifications']
const isCompacting = (told: Told) =>
  told.some((n) => n.method === 'thread.state' && n.params.reason === COMPACTING)
const results = (told: Told) =>
  told.flatMap((n) => (n.method === 'run.ended' ? [n.params.result] : []))

describe('a conversation that grew long', () => {
  test('is summarized as the turn ends, in the same run, and only then', async () => {
    const { app, notifications, inputs, service } = setup(() => [{ say: 'ok' }], extra)
    await create(service, 'short')
    await settle(notifications)
    expect(isCompacting(notifications)).toBe(false)

    const { runId } = await send(service, LONG)
    await settle(notifications, 2)
    expect(inputs.map((input) => input.prompt)).toEqual(['short', LONG, '/compact'])
    expect(isCompacting(notifications)).toBe(true)
    expect(results(notifications)).toEqual(['success', 'success'])

    // Its lines are the run's, after the reply, and none of them is a person's.
    const lines = app.lines.get(ID) ?? []
    const at = lines.findIndex(isCompactBoundary)
    expect(lines[at]?.runId).toBe(runId)
    expect(lines.slice(at).some((line) => line.author !== undefined)).toBe(false)
    const record = app.threads.get(ID)
    expect(record?.state).toBe('complete')
    expect(record?.stateReason).toBeUndefined()
    expect(record?.runner).toBeUndefined()
    expect(record?.usage?.runs).toBe(2)

    // Counted from the summary now, so the next turn does not do it again.
    await send(service, 'again')
    await settle(notifications, 3)
    expect(inputs.at(-1)?.prompt).toBe('again')
    await service.closeAll()
  })

  test('counts what an earlier process left, from its last summary', async () => {
    const { app, notifications, inputs, service } = setup(() => [{ say: 'ok' }], {
      ...extra,
      grace: { visible: 0, hidden: 0, closed: 0 }
    })
    await create(service, 'short')
    await settle(notifications)
    // Written by a Companion that did not summarize: its last line grows past the limit.
    const written = app.lines.get(ID) ?? []
    const last = written.at(-1)
    if (!last) throw new Error('no lines')
    last.raw = last.raw.replace('"ok"', JSON.stringify(LONG + LONG))
    await send(service, 'next')
    await settle(notifications, 2)
    expect(inputs.map((input) => input.prompt)).toEqual(['short', 'next', '/compact'])
    const lines = app.lines.get(ID) ?? []
    expect(carriedBytes(lines)).toBeLessThan(2000)
    expect(carriedBytes(lines.filter((line) => !isCompactBoundary(line)))).toBeGreaterThan(5000)
    await service.closeAll()
  })

  test('takes a message sent meanwhile once it is done', async () => {
    const { notifications, inputs, service } = setup(() => [{ say: 'ok' }], extra)
    await create(service, LONG)
    await until(() => isCompacting(notifications))
    expect(await send(service, 'next')).toEqual({ queued: true })
    await settle(notifications, 2)
    expect(inputs.map((input) => input.prompt)).toEqual([LONG, '/compact', 'next'])
    await service.closeAll()
  })

  test('stops when the run is stopped, and the answer stands', async () => {
    const { app, notifications, service } = setup(() => [{ say: 'ok' }], extra)
    await create(service, LONG)
    await until(() => isCompacting(notifications))
    await service.interrupt(ID)
    await settle(notifications)
    expect(results(notifications)).toEqual(['success'])
    expect((app.lines.get(ID) ?? []).some(isCompactBoundary)).toBe(false)
    await service.closeAll()
  })
})

test('a tool result that quotes a boundary is not one', () => {
  const line: TranscriptLine = {
    uuid: 'u1',
    cli: 'claude',
    type: 'user',
    ts: '2026-12-20T00:00:00.000Z',
    raw: '{"type":"user","subtype":"compact_boundary"}'
  }
  expect(isCompactBoundary(line)).toBe(false)
})
