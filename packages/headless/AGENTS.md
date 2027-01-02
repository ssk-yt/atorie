# Headless Atorie

`atorie mcp`: an MCP server a person's own coding agent starts, which opens Atorie Cloud documents with no Atorie open, reads them as they are now, and edits them (`docs/03-api.md` §2.10). The Companion's executable carries it (`tools/dev/atorie-companion/entry.ts`); it shares no process or code with the threads.

- The live room is the document; the stored `.fig` only starts it off. Every call waits for `room.current`, and an edit is answered only once it has left (`src/relay.ts`, `src/document.ts`).
- A document too large for a room of its layers (`RoomTooLargeError`) gets a room of changes, which goes on top of the latest stored file with every page loaded. Where the Cloud has none, it is read from its stored file, view-only, and opened again once that was saved since (`storedDocument` in `src/document.ts`).
- It never uploads the `.fig`. Its Yjs client number is above any a tab draws (`agentClientID`), so the next open tab is elected to save what the room holds unsaved.
- Rooms follow what `src/app/collab` does in a tab: a change to how rooms join, sync, or carry images goes in both.
- An agent starts it with every session, so a build answers through a small front door (`src/front.ts`) from what `describe.ts` recorded when it was compiled, and starts the full server (`mcp-full`) with the first call. Nothing the front door imports may reach core.
- Calls run one at a time: the process has one renderer, which `takeRenderer` points at a document.
- A tool that needs the app's files, tabs, selection, browser or service keys is listed in `APP_ONLY_TOOLS` (`src/server.ts`).
- stdout carries only the protocol; logs go to stderr. The sign-in stays in `mcp-sign-in.json`, readable by its owner only.
- What a package reads from its own folder at run time has to be carried by the executable too (`tools/dev/atorie-companion/build.ts`); check `atorie mcp` compiled, not only from the repository.
