import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBrowsers } from '#threads/browser/browsers'
import { BROWSER_DOWNLOADING } from '#threads/protocol/browser'

import { AGENT, DOC, ID, settle, setup } from './harness'

test('a thread given a page asks for the browser, downloads it, and goes on', async () => {
  let here: string | null = null
  const dataRoot = await mkdtemp(join(tmpdir(), 'atorie-browser-thread-'))
  const { notifications, opened, service } = setup(
    () => [
      { tool: 'mcp__browser__agent_browser_open', input: { url: 'example.com' }, result: 'opened' },
      { say: 'Seen.' }
    ],
    {
      browsers: createBrowsers({
        executable: 'true',
        dataRoot,
        userConfig: join(dataRoot, 'none.json'),
        resolve: async () => ({ addresses: ['93.184.216.34'], local: false }),
        find: () => here,
        download: async () => void (here = '/downloaded')
      })
    }
  )
  await service.create({
    documentId: DOC,
    id: ID,
    agent: AGENT.id,
    anchors: [],
    origin: { kind: 'user', by: 'sskyt' },
    title: 'Page',
    author: 'sskyt',
    firstMessage: { text: 'Look at example.com' }
  })
  const requested = () => notifications.find((n) => n.method === 'permission.request')
  while (!requested()) await Bun.sleep(2)
  const request = requested()
  if (request?.method !== 'permission.request') throw new Error('no request')
  expect(request.params.toolName).toBe('mcp__browser__agent_browser_install')
  service.respondPermission({ requestId: request.params.requestId, behavior: 'allow' })
  await settle(notifications)

  expect(opened[0]?.browser?.args[0]).toBe('mcp')
  const reasons = notifications.flatMap((n) =>
    n.method === 'thread.state' ? [n.params.reason] : []
  )
  expect(reasons).toContain(BROWSER_DOWNLOADING)
  const results = notifications.flatMap((n) => (n.method === 'tool.result' ? [n.params.ok] : []))
  expect(results).toEqual([true])
  expect(notifications.filter((n) => n.method === 'permission.request')).toHaveLength(1)
  await service.closeAll()
})
