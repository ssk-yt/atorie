# Threads (Companion)

The Companion: one local process per machine that runs agent threads with the user's own coding-agent CLI (Claude Code), serves the MCP tools those agents call, and talks to the app over one WebSocket (`docs/03-api.md`, chapter 2). It never runs on a server.

- Bind only to `127.0.0.1` and require the token from the ready line on every connection; the first frame is `{ type: 'register', token }` (`tests/server.test.ts`).
- Never touch Yjs or the shared data directly: ask the app with `data.*` methods, which decides which sync room to write (`docs/03-api.md` §2.2).
- Never read, copy, or forward CLI credentials, e-mail addresses, or account IDs; `CliStatus` carries only whether a CLI is found and logged in and its plan name (`src/clis/claude.ts`).
- Validate every frame with the Valibot schemas in `src/protocol/schema.ts`; malformed input gets a JSON-RPC error, never a throw that ends the socket.
- stdout carries only the ready line; logs go to stderr.
- A thread's agent reaches only OpenPencil's MCP server, the bundled plugin in `src/plugin`, its own browser (`src/browser`), and claude.ai artifacts it is given the link of: never the person's own settings, CLAUDE.md, hooks, or claude.ai connectors (`queryOptions` in `src/runners/claude.ts`).
