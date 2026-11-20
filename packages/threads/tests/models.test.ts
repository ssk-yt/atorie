import { describe, expect, test } from 'bun:test'

import type { ModelOption } from '#threads/protocol/schema'
import { pickEffort, pickModel } from '#threads/threads/models'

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
