import { afterEach, expect, test } from 'bun:test'

import * as v from 'valibot'
import { nextTick } from 'vue'

import type { ModelOption } from '@open-pencil/threads/protocol'

import type { CompanionClient } from '@/app/threads/companion/client'
import { companionRuntime } from '@/app/threads/companion/runtime'
import { followModels, liveModel, menuModels, modelLabel } from '@/app/threads/live/models'

const option = (id: string, label: string, aliases: string[] = []): ModelOption => ({
  id,
  label,
  aliases,
  efforts: ['low', 'medium'],
  defaultEffort: 'medium'
})
const OFFERED: Record<string, ModelOption[]> = {
  claude: [
    option('claude-opus-5-6', 'Opus 5.6', ['opus']),
    option('claude-opus-5-5', 'Opus 5.5'),
    option('claude-fable-5-2', 'Fable 5.2', ['fable']),
    option('claude-haiku-5-5', 'Haiku 5.5', ['haiku']),
    option('claude-haiku-4-5-20251001', 'Haiku 4.5')
  ],
  codex: [
    option('gpt-6.3-astra', 'GPT-6.3-Astra'),
    option('gpt-6.2-astra', 'GPT-6.2-Astra'),
    option('gpt-6.2-sol', 'GPT-6.2-Sol')
  ]
}
const READY = { found: true, loggedIn: true }
const MISSING = { found: false, loggedIn: false }

afterEach(() => {
  companionRuntime.hello = null
})

test('each ready CLI is asked for its models, the newest of each line first in its menu', async () => {
  const asked: unknown[] = []
  const client: CompanionClient = {
    request: async (_method, params) => {
      const { cli } = v.parse(v.object({ cli: v.string() }), params)
      asked.push(cli)
      return { models: OFFERED[cli] ?? [] }
    },
    on: () => () => undefined,
    close: () => undefined
  }
  companionRuntime.hello = {
    protocol: 1,
    companionVersion: '0.0.0',
    clis: { claude: READY, codex: MISSING },
    limits: { maxParallel: 3 }
  }
  followModels(client)
  expect(asked).toEqual(['claude'])
  // Installed while the app is open: its models come as it gets ready.
  companionRuntime.hello.clis.codex = READY
  await nextTick()
  await Bun.sleep(1)
  expect(asked).toEqual(['claude', 'codex'])

  const ids = (models: ModelOption[]) => models.map((model) => model.id)
  const claude = menuModels('claude')
  expect(ids(claude.newest)).toEqual(['claude-fable-5-2', 'claude-opus-5-6', 'claude-haiku-5-5'])
  expect(ids(claude.older)).toEqual(['claude-opus-5-5', 'claude-haiku-4-5-20251001'])
  const codex = menuModels('codex')
  expect(ids(codex.newest)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol'])
  expect(ids(codex.older)).toEqual(['gpt-6.2-astra'])
  expect(menuModels('agy')).toEqual({ newest: [], older: [] })

  expect(modelLabel('opus')).toBe('Opus 5.6')
  expect(modelLabel('gpt-6.2-sol')).toBe('GPT-6.2-Sol')
  expect(liveModel('codex', 'opus')).toBeUndefined()
})
