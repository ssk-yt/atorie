import { useStorage, type StorageLike } from '@vueuse/core'
import * as v from 'valibot'
import { effectScope, watch } from 'vue'

import { threadIdSchema } from '@open-pencil/threads/protocol'

import {
  AGENTS,
  MOCK_THREADS,
  mockUI,
  type MockDraft,
  type MockThread
} from '@/app/threads/mock/store'

import { sharePlaces } from './places'
import { openedThreadsRoom } from './room'
import { windowPlaceSchema } from './schema'
import { markUnsent, unsentThreads } from './unsent'

/*
 * What this device keeps of a document's threads that nobody else sees (04 §2.2): threads not
 * sent yet, drafts, where each window is (a sent thread's place is shared, `places.ts`), and the
 * dock. Everything is read back through a schema, so a value from an older version or another
 * app is dropped rather than trusted.
 */

const unsentSchema = v.array(
  v.object({
    id: threadIdSchema,
    agentName: v.string(),
    title: v.string(),
    anchorNodeId: v.optional(v.string()),
    pageId: v.optional(v.string()),
    createdAt: v.string()
  })
)
const windowsSchema = v.object({
  open: v.array(v.string()),
  collapsed: v.array(v.string()),
  offsets: v.record(v.string(), windowPlaceSchema)
})
const dockSchema = v.object({
  panes: v.array(v.object({ tabs: v.array(v.string()), active: v.nullable(v.string()) }))
})
const draftsSchema = v.record(
  v.string(),
  v.object({
    text: v.string(),
    comments: v.array(v.object({ id: v.string(), author: v.string(), text: v.string() })),
    excludedLayers: v.array(v.string())
  })
)
const prefsSchema = v.object({
  shrinkBelowZoom: v.nullable(v.number()),
  foldBelowZoom: v.nullable(v.number())
})

type Unsent = v.InferOutput<typeof unsentSchema>
type Windows = v.InferOutput<typeof windowsSchema>
type Dock = v.InferOutput<typeof dockSchema>
type Drafts = v.InferOutput<typeof draftsSchema>
type Prefs = v.InferOutput<typeof prefsSchema>

/** How long changes settle before they are written. */
const SAVE_SETTLE_MS = 300

/** A stored value read through its schema; anything else reads as `fallback`. */
function stored<T>(
  key: string,
  schema: v.GenericSchema<unknown, T>,
  fallback: T,
  storage: StorageLike | undefined
) {
  // Without a storage given, the browser's localStorage, which useStorage uses then.
  return useStorage<T>(key, fallback, storage, {
    serializer: {
      read: (raw) => {
        const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), schema), raw)
        return parsed.success ? parsed.output : fallback
      },
      write: (value) => JSON.stringify(value)
    },
    // A change in another tab is that tab's; this one keeps writing its own.
    listenToStorageChanges: false
  })
}

/** A thread not sent yet, as the list and its window show it, from what was kept of it. */
function unsentThread(entry: Unsent[number]): MockThread {
  return {
    id: entry.id,
    agent: AGENTS[entry.agentName] ?? { name: entry.agentName, color: '#64748b' },
    title: entry.title,
    state: 'pending',
    stateDetail: '最初の指示を待っています',
    anchor: null,
    anchorNodeId: entry.anchorNodeId,
    pageId: entry.pageId,
    hop: 0,
    lines: [],
    usage: { tokens: '0', cost: '$0.00' },
    updatedAtLabel: '今'
  }
}

function restore(state: {
  unsent: Unsent
  windows: Windows
  dock: Dock
  drafts: Drafts
}): Set<string> {
  for (const entry of state.unsent) {
    if (MOCK_THREADS.some((thread) => thread.id === entry.id)) continue
    markUnsent(entry.id)
    MOCK_THREADS.unshift(unsentThread(entry))
  }
  const known = new Set(MOCK_THREADS.map((thread) => thread.id))
  for (const id of state.windows.open) if (known.has(id)) mockUI.openWindows.add(id)
  for (const id of state.windows.collapsed) if (known.has(id)) mockUI.collapsed.add(id)
  for (const [id, offset] of Object.entries(state.windows.offsets))
    if (known.has(id)) mockUI.offsets.set(id, offset)
  const panes = state.dock.panes
    .map((pane) => {
      const tabs = pane.tabs.filter((id) => known.has(id))
      return {
        tabs,
        active: pane.active && tabs.includes(pane.active) ? pane.active : (tabs[0] ?? null)
      }
    })
    .filter((pane) => pane.tabs.length > 0)
  if (panes.length > 0) mockUI.dock.panes = panes
  for (const [id, draft] of Object.entries(state.drafts)) {
    if (!known.has(id) || mockUI.drafts.has(id)) continue
    const restored: MockDraft = { ...draft, attachments: [] }
    mockUI.drafts.set(id, restored)
  }
  return known
}

/** This document's part of the UI state, as it is kept. */
function snapshot(createdAt: Map<string, string>) {
  const known = new Set(MOCK_THREADS.map((thread) => thread.id))
  const mine = (id: string) => known.has(id)
  const unsent: Unsent = MOCK_THREADS.filter((thread) => unsentThreads.has(thread.id)).map(
    (thread) => {
      const at = createdAt.get(thread.id) ?? new Date().toISOString()
      createdAt.set(thread.id, at)
      const entry: Unsent[number] = {
        id: thread.id,
        agentName: thread.agent.name,
        title: thread.title,
        createdAt: at
      }
      if (thread.anchorNodeId) entry.anchorNodeId = thread.anchorNodeId
      if (thread.pageId) entry.pageId = thread.pageId
      return entry
    }
  )
  const windows: Windows = {
    open: [...mockUI.openWindows].filter(mine),
    collapsed: [...mockUI.collapsed].filter(mine),
    offsets: Object.fromEntries([...mockUI.offsets].filter(([id]) => mine(id)))
  }
  const dock: Dock = {
    panes: mockUI.dock.panes.map((pane) => ({
      tabs: pane.tabs.filter(mine),
      active: pane.active && mine(pane.active) ? pane.active : null
    }))
  }
  // Attached files are not kept: a File cannot be stored, and reading it back is the picker's.
  const drafts: Drafts = Object.fromEntries(
    [...mockUI.drafts]
      .filter(([id, draft]) => mine(id) && (draft.text || draft.comments.length > 0))
      .map(([id, draft]) => [
        id,
        { text: draft.text, comments: draft.comments, excludedLayers: draft.excludedLayers }
      ])
  )
  return { unsent, windows, dock, drafts }
}

/**
 * Keeps the open document's threads' local state on this device from now on, after putting back
 * what was kept (04 §2.2). Returns how to stop, for when another document opens.
 */
export function keepLocally(documentId: string, storage?: StorageLike): () => void {
  const scope = effectScope(true)
  scope.run(() => {
    const prefix = `atorie:${documentId}`
    const kept = {
      unsent: stored<Unsent>(`${prefix}:unsent`, unsentSchema, [], storage),
      windows: stored<Windows>(
        `${prefix}:windows`,
        windowsSchema,
        { open: [], collapsed: [], offsets: {} },
        storage
      ),
      dock: stored<Dock>(`${prefix}:dock`, dockSchema, { panes: [] }, storage),
      drafts: stored<Drafts>(`${prefix}:drafts`, draftsSchema, {}, storage)
    }
    const createdAt = new Map(kept.unsent.value.map((entry) => [entry.id, entry.createdAt]))
    restore({
      unsent: kept.unsent.value,
      windows: kept.windows.value,
      dock: kept.dock.value,
      drafts: kept.drafts.value
    })
    // A sent thread's place is the room's, which wins over what this device kept (`places.ts`).
    const room = openedThreadsRoom(documentId)
    if (room) sharePlaces(room)
    let timer: ReturnType<typeof setTimeout> | null = null
    watch(
      () => snapshot(createdAt),
      (next) => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => {
          kept.unsent.value = next.unsent
          kept.windows.value = next.windows
          kept.dock.value = next.dock
          kept.drafts.value = next.drafts
        }, SAVE_SETTLE_MS)
      }
    )
  })
  return () => scope.stop()
}

let prefsKept = false

/**
 * The zoom preferences (05 §11.1 全般, 01 FR-E09), kept for every document on this device. `null`
 * means off, as 0 does in the UI state.
 */
export function keepPrefsLocally() {
  if (prefsKept) return
  prefsKept = true
  effectScope(true).run(() => {
    const prefs = stored<Prefs | null>('atorie:prefs', v.nullable(prefsSchema), null, undefined)
    if (prefs.value) {
      mockUI.scaleBelowZoom = prefs.value.shrinkBelowZoom ?? 0
      mockUI.foldBelowZoom = prefs.value.foldBelowZoom ?? 0
    }
    watch(
      () => [mockUI.scaleBelowZoom, mockUI.foldBelowZoom] as const,
      ([shrink, fold]) => {
        prefs.value = { shrinkBelowZoom: shrink || null, foldBelowZoom: fold || null }
      }
    )
  })
}
