import { startEditorMCP } from '#threads/server/editor-bridge'

// On its own, since the server puts its own `Response` in place of the process's.
const served = await startEditorMCP({
  editorOrigin: 'http://localhost',
  dataRoot: process.argv[2],
  root: process.argv[2]
})
process.stdout.write(`${JSON.stringify(served.mcp)}\n`)
process.stdin.on('end', () => void served.close().then(() => process.exit(0)))
process.stdin.resume()
