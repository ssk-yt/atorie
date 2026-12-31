import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import type { CLIName } from '#threads/protocol/schema'
import * as v from 'valibot'

import { DAY_MS } from '@open-pencil/std/timing'

import { MIGRATIONS } from './migrations'

/** How much of the event log a document keeps (06 §3, cleanup). */
const EVENTS_PER_DOCUMENT = 10_000
const EVENTS_DAYS = 7
const PERMISSIONS_DAYS = 30
const UNSETTLED_DAYS = 90
const INBOX_READ_DAYS = 30
const INBOX_UNREAD_DAYS = 90

export type ProcessState = 'none' | 'starting' | 'warm' | 'running'

/** An event as it is sent again to a tab that reconnects (03 §2.4 `threads.subscribe` `since`). */
export interface StoredEvent {
  seq: number
  method: string
  params: unknown
}

const seqRowSchema = v.object({ seq: v.number() })
const eventRowSchema = v.object({ seq: v.number(), method: v.string(), params: v.string() })
const valueRowSchema = v.object({ value: v.string() })
const toolRowSchema = v.object({ tool_name: v.string() })
const runRowSchema = v.object({
  run_id: v.string(),
  thread_id: v.string(),
  document_id: v.string()
})
const versionRowSchema = v.object({ user_version: v.number() })

const ago = (days: number, now: number) => new Date(now - days * DAY_MS).toISOString()

function rows<T extends v.GenericSchema>(schema: T, values: unknown[]): v.InferOutput<T>[] {
  return values.flatMap((value) => {
    const parsed = v.safeParse(schema, value)
    return parsed.success ? [parsed.output] : []
  })
}

/** Applies the migrations the file has not had yet, each in its own transaction. */
function migrate(db: Database) {
  const version =
    rows(versionRowSchema, [db.query('PRAGMA user_version').get()])[0]?.user_version ?? 0
  MIGRATIONS.forEach((sql, index) => {
    const step = index + 1
    if (step <= version) return
    db.transaction(() => {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${step}`)
    })()
  })
}

/**
 * This machine's own record of its threads (06 §3): settings, what was allowed for a thread, the
 * permission log, the CLI processes, and the events sent to the tabs. Nothing in it is shared.
 */
export function openStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path, { create: true })
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  migrate(db)
  const now = () => new Date().toISOString()

  return {
    settings: {
      get(key: string): unknown {
        const row = rows(valueRowSchema, [
          db.query('SELECT value FROM settings WHERE key = ?').get(key)
        ])[0]
        if (!row) return undefined
        const parsed = v.safeParse(v.pipe(v.string(), v.parseJson()), row.value)
        return parsed.success ? parsed.output : undefined
      },
      set(key: string, value: unknown) {
        db.query(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'
        ).run(key, JSON.stringify(value))
      }
    },

    remembered: {
      list(threadId: string): string[] {
        const found = db.query('SELECT tool_name FROM remembered WHERE thread_id = ?').all(threadId)
        return rows(toolRowSchema, found).map((row) => row.tool_name)
      },
      add(threadId: string, toolName: string) {
        db.query(
          'INSERT OR IGNORE INTO remembered (thread_id, tool_name, created_at) VALUES (?, ?, ?)'
        ).run(threadId, toolName, now())
      }
    },

    permissions: {
      requested(request: {
        requestId: string
        threadId: string
        toolName: string
        input: unknown
      }) {
        db.query(
          'INSERT OR IGNORE INTO permissions (request_id, thread_id, tool_name, input, requested_at) VALUES (?, ?, ?, ?, ?)'
        ).run(
          request.requestId,
          request.threadId,
          request.toolName,
          JSON.stringify(request.input),
          now()
        )
      },
      answered(
        requestId: string,
        behavior: 'allow' | 'deny' | 'timeout',
        remember?: 'once' | 'thread'
      ) {
        db.query(
          'UPDATE permissions SET behavior = ?, remember = ?, answered_at = ? WHERE request_id = ?'
        ).run(behavior, remember ?? null, now(), requestId)
      }
    },

    sessions: {
      opened(session: {
        threadId: string
        documentId: string
        cli: CLIName
        sessionId: string
        cwd: string
      }) {
        db.query(
          `INSERT INTO sessions (thread_id, document_id, cli, session_id, cwd, process_state)
           VALUES (?, ?, ?, ?, ?, 'warm')
           ON CONFLICT (thread_id) DO UPDATE SET document_id = excluded.document_id,
             cli = excluded.cli, session_id = excluded.session_id, cwd = excluded.cwd, process_state = 'warm'`
        ).run(session.threadId, session.documentId, session.cli, session.sessionId, session.cwd)
      },
      state(threadId: string, state: ProcessState) {
        const ran = state === 'running' ? now() : null
        db.query(
          'UPDATE sessions SET process_state = ?, last_run_at = COALESCE(?, last_run_at) WHERE thread_id = ?'
        ).run(state, ran, threadId)
      },
      focused(threadId: string) {
        db.query('UPDATE sessions SET last_focused_at = ? WHERE thread_id = ?').run(now(), threadId)
      },
      /** No process outlives the Companion: what a crash left as running is not. */
      settle() {
        db.exec("UPDATE sessions SET process_state = 'none'")
      }
    },

    /**
     * The runs that hold their threads' locks, until the threads say they ended: those of a
     * Companion that stopped with the app are still here when the next one starts.
     */
    unsettled: {
      add(run: { runId: string; threadId: string; documentId: string }) {
        db.query(
          'INSERT OR REPLACE INTO unsettled_runs (run_id, thread_id, document_id, started_at) VALUES (?, ?, ?, ?)'
        ).run(run.runId, run.threadId, run.documentId, now())
      },
      settled(runId: string) {
        db.query('DELETE FROM unsettled_runs WHERE run_id = ?').run(runId)
      },
      list() {
        const found = db.query('SELECT run_id, thread_id, document_id FROM unsettled_runs').all()
        return rows(runRowSchema, found).map((row) => ({
          runId: row.run_id,
          threadId: row.thread_id,
          documentId: row.document_id
        }))
      }
    },

    events: {
      add(
        documentId: string,
        threadId: string | undefined,
        method: string,
        params: unknown
      ): number {
        db.query(
          'INSERT INTO events (document_id, thread_id, method, params, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(documentId, threadId ?? null, method, JSON.stringify(params), now())
        return (
          rows(seqRowSchema, [db.query('SELECT last_insert_rowid() AS seq').get()])[0]?.seq ?? 0
        )
      },
      /** The latest event's number for a document: where a tab that subscribes now starts. */
      latest(documentId: string): number {
        const row = db
          .query('SELECT MAX(seq) AS seq FROM events WHERE document_id = ?')
          .get(documentId)
        return rows(seqRowSchema, [row])[0]?.seq ?? 0
      },
      since(documentId: string, seq: number): StoredEvent[] {
        const found = db
          .query(
            'SELECT seq, method, params FROM events WHERE document_id = ? AND seq > ? ORDER BY seq'
          )
          .all(documentId, seq)
        return rows(eventRowSchema, found).flatMap((row) => {
          const params = v.safeParse(v.pipe(v.string(), v.parseJson()), row.params)
          return params.success ? [{ seq: row.seq, method: row.method, params: params.output }] : []
        })
      }
    },

    /** Drops what the store keeps no longer (06 §3, at start and once a day). */
    cleanup(at = Date.now()) {
      db.transaction(() => {
        db.query('DELETE FROM events WHERE created_at < ?').run(ago(EVENTS_DAYS, at))
        db.query(
          `DELETE FROM events WHERE seq IN (
             SELECT seq FROM (
               SELECT seq, ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY seq DESC) AS n FROM events
             ) WHERE n > ?)`
        ).run(EVENTS_PER_DOCUMENT)
        db.query('DELETE FROM unsettled_runs WHERE started_at < ?').run(ago(UNSETTLED_DAYS, at))
        db.query('DELETE FROM permissions WHERE requested_at < ?').run(ago(PERMISSIONS_DAYS, at))
        db.query('DELETE FROM local_inbox WHERE read_at IS NOT NULL AND created_at < ?').run(
          ago(INBOX_READ_DAYS, at)
        )
        db.query('DELETE FROM local_inbox WHERE read_at IS NULL AND created_at < ?').run(
          ago(INBOX_UNREAD_DAYS, at)
        )
      })()
    },

    close() {
      db.close()
    }
  }
}

export type ThreadsStore = ReturnType<typeof openStore>
