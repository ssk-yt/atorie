import { describe, expect, test } from 'bun:test'

import type { ModelOption } from '#threads/protocol/schema'
import { createModelPicker, pickEffort, pickModel } from '#threads/threads/models'

const model = (id: string, aliases: string[] = []): ModelOption => ({
  id,
  label: id,
  aliases,
  efforts: ['low', 'medium', 'high'],
  defaultEffort: 'medium'
})
const CLAUDE = [
  model('claude-opus-5-5', ['opus']),
  model('claude-fable-5-2'),
  model('claude-sonnet-5-5', ['sonnet']),
  model('claude-haiku-5-5', ['haiku'])
]

describe('picking a model', () => {
  test('an offered model or alias is used as is', () => {
    expect(pickModel('opus', CLAUDE)).toEqual({ model: CLAUDE[0] ?? null, fallback: false })
    expect(pickModel('claude-haiku-5-5', CLAUDE).fallback).toBe(false)
  })

  test('a missing model falls to its family, then the next family down', () => {
    expect(pickModel('claude-opus-6', CLAUDE).model?.id).toBe('claude-opus-5-5')
    const noOpus = CLAUDE.filter((m) => !m.id.includes('opus'))
    expect(pickModel('claude-opus-5-5', noOpus).model?.id).toBe('claude-sonnet-5-5')
    expect(pickModel('claude-haiku-9', [model('claude-opus-5-5')]).model?.id).toBe(
      'claude-opus-5-5'
    )
  })

  test('with no list the CLI judges the requested model', () => {
    expect(pickModel('opus', [])).toEqual({ model: null, fallback: false })
  })

  test('an effort the model lacks becomes its default', () => {
    expect(pickEffort('max', CLAUDE[0] ?? null)).toBe('medium')
    expect(pickEffort('low', CLAUDE[0] ?? null)).toBe('low')
    expect(pickEffort('max', null)).toBe('max')
  })
})

describe('an updated CLI', () => {
  test('its new models are there the next time the menu opens, asked once a version', async () => {
    let version = '1.0.0'
    let asked = 0
    const updates: string[] = []
    const picker = createModelPicker({
      models: async () => {
        asked += 1
        return [model(version === '1.0.0' ? 'claude-opus-5-5' : 'claude-opus-6')]
      },
      version: async () => version,
      updated: () => updates.push(version)
    })
    expect((await picker.list()).map((m) => m.id)).toEqual(['claude-opus-5-5'])
    await picker.refresh()
    expect(asked).toBe(1)
    version = '1.1.0'
    expect((await picker.refresh()).map((m) => m.id)).toEqual(['claude-opus-6'])
    await picker.refresh()
    expect(asked).toBe(2)
    expect(updates).toEqual(['1.1.0'])
    expect((await picker.pick('claude-opus-6', undefined)).fallbackFrom).toBeNull()
  })

  test('a list that cannot be read keeps the one before', async () => {
    let version = '1.0.0'
    const picker = createModelPicker({
      models: async () => {
        if (version !== '1.0.0') throw new Error('no answer')
        return [model('claude-opus-5-5')]
      },
      version: async () => version
    })
    await picker.list()
    version = '1.1.0'
    expect((await picker.refresh()).map((m) => m.id)).toEqual(['claude-opus-5-5'])
  })

  test('with no model asked for, its default runs, and nothing is said of it', async () => {
    const picker = createModelPicker({ models: async () => [model('gpt-2'), model('gpt-1')] })
    expect(await picker.pick(undefined, undefined)).toMatchObject({
      model: 'gpt-2',
      fallbackFrom: null
    })
  })
})
