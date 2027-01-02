import { spawn } from 'node:child_process'
import { Console } from 'node:console'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { createAccount, type Account } from '#headless/account'
import { CARRIED_ASSETS } from '#headless/carried'
import { openCloudDocument, type CloudDocument } from '#headless/document'
import { listDocuments, matchDocuments, resolveDocument } from '#headless/find'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { pick } from 'es-toolkit/object'
import * as v from 'valibot'

import { CloudAPIError, type CloudAPIClient } from '@open-pencil/cloud/client'
import { setCanvasKitLocator } from '@open-pencil/core/canvaskit'
import { fontManager } from '@open-pencil/core/text'
import { ALL_TOOLS, isToolExposed } from '@open-pencil/core/tools'
import { fail, ok, registerTools, toolInputSchema } from '@open-pencil/mcp'
import { errorMessage } from '@open-pencil/std/errors'
import { isRecord } from '@open-pencil/std/records'
import { MINUTE_MS, SECOND_MS } from '@open-pencil/std/timing'

/**
 * Tools of the app's MCP server that need what only the app has: its files, tabs, selection and
 * canvas, threads, a browser to run code layers in, or keys for its services.
 */
export const APP_ONLY_TOOLS = [
  'open_document',
  'save_document',
  'create_document',
  'list_recent_documents',
  'activate_document',
  'get_settings',
  'update_settings',
  'get_selection',
  'set_selection',
  'zoom_to_fit',
  'get_viewport',
  'set_viewport',
  'set_thread_summary',
  'place_thread',
  'set_thread_island',
  'start_thread',
  'post_to_thread',
  'list_threads',
  'get_thread',
  // Comments live on the server, not in the room's document.
  'list_comments',
  'add_comment',
  'reply_to_comment',
  'resolve_comment',
  'create_code_layer',
  'update_code_layer',
  'set_code_layer_params',
  'capture_code_layer',
  'list_libraries',
  'insert_library_component',
  'search_stock_photos',
  'search_web'
]

const INSTRUCTIONS = [
  "Atorie is a design editor; these tools read and edit the person's designs in Atorie Cloud, with no Atorie open.",
  'Start with open_document, given a link, an ID or a name; find_documents lists what there is.',
  'What you read is always the design as it is now, and what you change shows at once to anyone who has it open.',
  'Read with get_page_tree, get_node, get_jsx and export_image; build layers from JSX with render, and change them with update_node and the set_* tools. undo takes back your own last edit.',
  'A document too large for live editing opens view-only, as it was last saved; view_only_because says so.',
  'A call that names no document works on the one last opened or worked on. page_id picks a page of it, from list_pages.'
].join(' ')

/** How long a document no call has worked on stays open. */
const IDLE_MS = 15 * MINUTE_MS
const LIST_LIMIT = 50

type Command = {
  command?: unknown
  args?: Record<string, unknown>
}

const text = (value: unknown) => (typeof value === 'string' && value.length > 0 ? value : undefined)

export type DocumentsOptions = {
  account: Pick<Account, 'client' | 'forget'>
  server: string
  agentName: () => string
  open?: typeof openCloudDocument
  idleMs?: number
}

/** The documents one agent has open, and its calls on them, one at a time. */
export function createDocuments(options: DocumentsOptions) {
  const open = options.open ?? openCloudDocument
  const idleMs = options.idleMs ?? IDLE_MS
  const opened = new Map<string, { document: CloudDocument; usedAt: number }>()
  let last: string | null = null
  /** The document whose shapes the process's one renderer holds. */
  let drawn: CloudDocument | null = null
  let turn: Promise<unknown> = Promise.resolve()

  /** Runs calls in the order they came: they share a renderer, and edits must not interleave. */
  function inTurn<T>(run: () => Promise<T>): Promise<T> {
    const result = turn.then(run)
    turn = result.catch(() => undefined)
    return result
  }

  /** Runs a request to the Cloud, signing in again once when it no longer takes the sign-in. */
  async function withCloud<T>(request: (cloud: CloudAPIClient) => Promise<T>): Promise<T> {
    try {
      return await request(await options.account.client())
    } catch (error) {
      if (!(error instanceof CloudAPIError)) throw error
      if (error.status === 401) {
        await options.account.forget()
        return request(await options.account.client())
      }
      if (error.status === 403 || error.status === 404)
        throw new Error('There is no such document, or this account cannot open it', {
          cause: error
        })
      throw error
    }
  }

  async function closeDocument(id: string) {
    const entry = opened.get(id)
    if (!entry) return false
    opened.delete(id)
    if (drawn === entry.document) drawn = null
    await entry.document.close()
    return true
  }

  /**
   * The open document `id`, opened again when its room ended, as after a restore, or when it is
   * read from a stored file that was saved since.
   */
  async function documentAt(id: string): Promise<CloudDocument> {
    const entry = opened.get(id)
    let document = entry?.document
    if (document?.ended() !== null || (await withCloud(document.outdated))) {
      const storedOnly = document?.storedOnly
      if (document) await closeDocument(id)
      document = await withCloud((cloud) =>
        open({ cloud, documentId: id, agentName: options.agentName(), storedOnly })
      )
      drawn = document
    }
    opened.set(id, { document, usedAt: Date.now() })
    last = id
    if (drawn !== document) {
      document.takeRenderer()
      drawn = document
    }
    return document
  }

  function target(args: Record<string, unknown>): string {
    const id = text(args.document_id) ?? last
    if (!id) throw new Error('No document is open. Open one with open_document first.')
    return id
  }

  const summary = (document: CloudDocument) => ({
    id: document.id,
    name: document.name(),
    permission: document.permission,
    ...(document.readOnlyReason ? { view_only_because: document.readOnlyReason } : {}),
    current_page_id: document.currentPageId(),
    pages: document.pages()
  })

  async function answer({ command, args = {} }: Command): Promise<unknown> {
    if (command === 'list_documents')
      return { documents: [...opened.values()].map(({ document }) => summary(document)) }
    const id = target(args)
    if (command === 'close_document') {
      if (last === id) last = null
      return { closed: await closeDocument(id) }
    }
    const document = await documentAt(id)
    try {
      if (command === 'undo' || command === 'redo') return await document.step(command)
      if (command !== 'tool') throw new Error(`Atorie cannot answer "${String(command)}" here`)
      const def = ALL_TOOLS.find((tool) => tool.name === args.name && isToolExposed(tool, 'mcp'))
      if (!def) throw new Error(`Unknown tool: ${String(args.name)}`)
      const toolArgs = isRecord(args.args) ? args.args : {}
      return (await document.call(def, toolArgs, text(args.page_id))).result
    } finally {
      const entry = opened.get(id)
      if (entry) entry.usedAt = Date.now()
    }
  }

  const sweep = setInterval(
    () => {
      for (const [id, { usedAt }] of opened) {
        if (Date.now() - usedAt < idleMs) continue
        void inTurn(async () => {
          const entry = opened.get(id)
          if (entry && Date.now() - entry.usedAt >= idleMs) await closeDocument(id)
        }).catch((error: unknown) =>
          process.stderr.write(`[atorie] could not close a document: ${errorMessage(error)}\n`)
        )
      }
    },
    Math.min(idleMs, MINUTE_MS)
  )
  sweep.unref()

  return {
    /** Answers the MCP tools' commands as the app's bridge does. */
    sendRPC: async (body: Record<string, unknown>): Promise<unknown> => ({
      ok: true,
      result: await inTurn(() => answer(body))
    }),
    find: (query: string) =>
      withCloud(async (cloud) => {
        const found = matchDocuments(await listDocuments(cloud), query)
        return { documents: found.slice(0, LIST_LIMIT), total: found.length }
      }),
    open: (named: string) =>
      inTurn(async () => {
        const id = await withCloud((cloud) => resolveDocument(cloud, named, options.server))
        return summary(await documentAt(id))
      }),
    /** Leaves every room once the calls before it are done. */
    close: () =>
      inTurn(async () => {
        clearInterval(sweep)
        await Promise.all([...opened.keys()].map(closeDocument))
      })
  }
}

export function createHeadlessMCPServer(options: {
  account: Pick<Account, 'client' | 'forget'>
  server: string
  version: string
  /** The folder exports are written in and images read from; null keeps the tools off files. */
  root: string | null
  /** The tools the person turned off in the app. */
  disabledTools?: string[]
}) {
  const mcp = new McpServer(
    { name: 'atorie', version: options.version },
    { instructions: INSTRUCTIONS }
  )
  const documents = createDocuments({
    account: options.account,
    server: options.server,
    agentName: () => mcp.server.getClientVersion()?.name ?? 'Agent'
  })
  registerTools(mcp, {
    policy: {
      allowEval: false,
      disabledTools: [...APP_ONLY_TOOLS, ...(options.disabledTools ?? [])],
      scope: 'document'
    },
    mcpRoot: options.root,
    sendRPC: documents.sendRPC
  })
  mcp.registerTool(
    'find_documents',
    {
      description:
        "Lists the person's documents in Atorie Cloud, newest first, with their IDs: their workspaces' and those shared with them.",
      inputSchema: toolInputSchema(
        v.strictObject({
          query: v.optional(
            v.pipe(v.string(), v.description('Words the name holds; leave out to list all'))
          )
        })
      ),
      annotations: { readOnlyHint: true }
    },
    async ({ query }) => {
      try {
        return ok(await documents.find(query ?? ''))
      } catch (error) {
        return fail(error)
      }
    }
  )
  mcp.registerTool(
    'open_document',
    {
      description:
        'Opens a document in Atorie Cloud for the other tools to read and edit, and answers its pages. Later calls work on it.',
      inputSchema: toolInputSchema(
        v.strictObject({
          document: v.pipe(
            v.string(),
            v.minLength(1),
            v.description("The document's link, ID, or name")
          )
        })
      ),
      annotations: { readOnlyHint: true }
    },
    async ({ document }) => {
      try {
        return ok(await documents.open(document))
      } catch (error) {
        return fail(error)
      }
    }
  )
  return { mcp, close: documents.close }
}

function openBrowser(url: string) {
  const [command, ...args] = {
    win32: ['rundll32', 'url.dll,FileProtocolHandler'],
    darwin: ['open']
  }[process.platform as string] ?? ['xdg-open']
  const child = spawn(command, [...args, url], { stdio: 'ignore', detached: true })
  // A machine with no browser: the tool's answer carries the link.
  child.on('error', () => undefined)
  child.unref()
}

/** The Cloud a run from the repository, not compiled for one, signs in to. */
const DEFAULT_SERVER = 'https://atorie.ssk.yt'
const LEAVE_TIMEOUT_MS = 8 * SECOND_MS

/** Has a compiled Companion draw with the files it carries, having no package folders to read. */
function useCarriedAssets() {
  if (!CARRIED_ASSETS) return
  const { canvaskit, fonts } = CARRIED_ASSETS
  setCanvasKitLocator(() => pathToFileURL(canvaskit).href)
  fontManager.setBundledFontLocator((file) =>
    Object.hasOwn(fonts, file) ? pathToFileURL(fonts[file]).href : file
  )
}

/** Runs `atorie mcp`: an MCP server on stdin and stdout, for as long as its client keeps it. */
export async function runHeadlessMCP() {
  // The Companion's own settings (`packages/threads/src/main.ts`): its server, set when it is
  // compiled, and its data folder.
  const server = process.env.ATORIE_EDITOR_URL || DEFAULT_SERVER
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  const dataRoot = process.env.ATORIE_THREADS_DATA || join(dataHome, 'atorie')
  useCarriedAssets()
  // The protocol owns stdout; whatever the editor's code logs goes where a client shows logs.
  Object.assign(globalThis.console, pick(new Console(process.stderr), ['log', 'info', 'debug']))
  const account = createAccount({
    server,
    file: join(dataRoot, 'mcp-sign-in.json'),
    token: process.env.ATORIE_MCP_TOKEN || undefined,
    openBrowser
  })
  const { mcp, close } = createHeadlessMCPServer({
    account,
    server,
    version: process.env.ATORIE_COMPANION_BUILD || '0.0.0',
    root: process.cwd(),
    disabledTools: process.env.OPENPENCIL_MCP_DISABLED_TOOLS?.split(',')
  })
  let leaving = false
  const leave = () => {
    if (leaving) return
    leaving = true
    setTimeout(() => process.exit(0), LEAVE_TIMEOUT_MS)
    void close()
      .catch((error: unknown) => process.stderr.write(`[atorie] ${errorMessage(error)}\n`))
      .finally(() => process.exit(0))
  }
  process.stdin.on('end', leave)
  process.stdin.on('close', leave)
  process.on('SIGINT', leave)
  process.on('SIGTERM', leave)
  await mcp.connect(new StdioServerTransport())
}
