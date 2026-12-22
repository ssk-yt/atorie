import { describe, expect, test } from 'bun:test'

import { decide, type PermissionContext } from '#threads/threads/permissions'

const context = (overrides: Partial<PermissionContext> = {}): PermissionContext => ({
  mode: 'auto',
  cwd: '/data/threads/doc/t_1',
  readOnly: new Set(['get_selection', 'export_image']),
  remembered: new Set(),
  ...overrides
})

describe('permission modes', () => {
  test('Auto allows edits but asks for eval, close and save', () => {
    expect(decide('mcp__openpencil__set_fill', {}, context()).behavior).toBe('allow')
    for (const tool of ['eval', 'close_document', 'save_document'])
      expect(decide(`mcp__openpencil__${tool}`, {}, context()).behavior).toBe('ask')
  })

  test('Ask asks for edits and lets reads through', () => {
    const ask = context({ mode: 'ask' })
    expect(decide('mcp__openpencil__set_fill', {}, ask).behavior).toBe('ask')
    expect(decide('mcp__openpencil__get_selection', {}, ask).behavior).toBe('allow')
  })

  test('Plan denies edits and file writes', () => {
    const plan = context({ mode: 'plan' })
    expect(decide('mcp__openpencil__set_fill', {}, plan).behavior).toBe('deny')
    expect(decide('mcp__openpencil__eval', {}, plan).behavior).toBe('deny')
    expect(decide('Write', { file_path: 'notes.md' }, plan).behavior).toBe('deny')
    expect(decide('Read', { file_path: 'notes.md' }, plan).behavior).toBe('allow')
  })

  test('a tool allowed for the thread is not asked for again', () => {
    const remembered = context({ mode: 'ask', remembered: new Set(['mcp__openpencil__eval']) })
    expect(decide('mcp__openpencil__eval', {}, remembered).behavior).toBe('allow')
  })

  test('file tools stay in the working folder', () => {
    expect(decide('Read', { file_path: '/data/threads/doc/t_1/a.png' }, context()).behavior).toBe(
      'allow'
    )
    expect(decide('Read', { file_path: '/home/me/.ssh/id_ed25519' }, context()).behavior).toBe(
      'deny'
    )
    expect(decide('Edit', { file_path: '../t_2/x.md' }, context()).behavior).toBe('deny')
    expect(decide('Glob', { pattern: '**/*' }, context()).behavior).toBe('allow')
  })

  test("without the server's list, names decide what reads", () => {
    const unknown = context({ mode: 'ask', readOnly: null })
    expect(decide('mcp__openpencil__get_page', {}, unknown).behavior).toBe('allow')
    expect(decide('mcp__openpencil__set_fill', {}, unknown).behavior).toBe('ask')
  })

  test('an artifact is read by its link, into the working folder, and nothing else', () => {
    const url = 'https://claude.ai/artifact/abc'
    const read = { action: 'read', url }
    expect(decide('Artifact', read, context({ mode: 'plan' })).behavior).toBe('allow')
    expect(decide('Artifact', { ...read, out_dir: 'artifacts/abc' }, context()).behavior).toBe(
      'allow'
    )
    expect(decide('Artifact', { ...read, out_dir: '../t_2' }, context()).behavior).toBe('deny')
    for (const input of [
      { file_path: 'a.html' },
      { action: 'list' },
      { action: 'delete_asset', url }
    ])
      expect(decide('Artifact', input, context()).behavior).toBe('deny')
  })

  test('other tools are never available', () => {
    expect(decide('Bash', { command: 'ls' }, context()).behavior).toBe('deny')
    expect(decide('mcp__other__run', {}, context()).behavior).toBe('deny')
  })
})
