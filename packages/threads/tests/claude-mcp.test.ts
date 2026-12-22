import { expect, test } from 'bun:test'

import { createClaudeMCP } from '#threads/clis/claude-mcp'

const PROGRAM = '/data/bin/atorie'

/** Claude Code's `mcp` commands, over a list of one server. */
function fakeClaude(registered: string | null) {
  const commands: string[][] = []
  let command = registered
  const run = async ([, , action, ...rest]: string[]) => {
    commands.push([action, ...rest])
    if (action === 'get')
      return command === null
        ? { code: 1, output: 'No MCP server named "atorie".' }
        : { code: 0, output: `atorie:\n  Scope: User config\n  Command: ${command}\n  Args: mcp` }
    command = action === 'add' ? (rest.at(-2) ?? null) : null
    return { code: 0, output: '' }
  }
  return { commands, mcp: createClaudeMCP({ program: PROGRAM, run }) }
}

test('adds it for every project, and takes it away', async () => {
  const { commands, mcp } = fakeClaude(null)
  expect(await mcp.state()).toBe('not-added')
  expect(await mcp.add()).toBe('added')
  expect(commands).toContainEqual(['add', '--scope', 'user', 'atorie', PROGRAM, 'mcp'])
  expect(await mcp.remove()).toBe('not-added')
})

test("leaves another program of the same name, the person's own, as it is", async () => {
  const { commands, mcp } = fakeClaude('/elsewhere/atorie-thing')
  expect(await mcp.add()).toBe('other')
  expect(await mcp.remove()).toBe('other')
  expect(commands.every(([action]) => action === 'get')).toBe(true)
})

test('says why Claude Code refused', async () => {
  const mcp = createClaudeMCP({
    program: PROGRAM,
    run: async ([, , action]) =>
      action === 'get' ? { code: 1, output: '' } : { code: 1, output: 'not allowed by policy' }
  })
  await expect(mcp.add()).rejects.toThrow('not allowed by policy')
})
