import { SECOND_MS, sleep } from '@open-pencil/std/timing'

/*
 * What this browser kept under the fork's name from before the rename (openfigma, now Atorie),
 * moved once to the names now, before the app opens any of it: settings, drafts, and the paired
 * Companion in localStorage, the page's peer in sessionStorage, and the threads' IndexedDB
 * databases. A browser that kept nothing under the old names finds nothing to move.
 */

const KEY_FROM = 'openfigma:'
const KEY_TO = 'atorie:'
const DATABASE_FROM = 'openfigma-'
const DATABASE_TO = 'atorie-'
/** How long the app waits for the move: a tab still open on the old names can hold it up. */
const MOVE_WAIT_MS = 5 * SECOND_MS

/** Keys under the old prefix move to the new one, unless one of the new name is already kept. */
function moveKeys(storage: Storage): void {
  const old = Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(
    (key): key is string => key?.startsWith(KEY_FROM) ?? false
  )
  for (const key of old) {
    const renamed = KEY_TO + key.slice(KEY_FROM.length)
    const value = storage.getItem(key)
    if (value !== null && storage.getItem(renamed) === null) storage.setItem(renamed, value)
    storage.removeItem(key)
  }
}

function answer<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result)
    })
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('IndexedDB request failed'))
    })
  })
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.addEventListener('complete', () => {
      resolve()
    })
    transaction.addEventListener('abort', () => {
      reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
    })
  })
}

interface StoreShape {
  name: string
  keyPath: string | string[] | null
  autoIncrement: boolean
  indexes: { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[]
  keys: IDBValidKey[]
  values: unknown[]
}

/** Every store of `database`, with its shape and what it holds. */
async function readStores(database: IDBDatabase): Promise<StoreShape[]> {
  const names = Array.from(database.objectStoreNames)
  if (names.length === 0) return []
  const transaction = database.transaction(names, 'readonly')
  const finished = done(transaction)
  const stores = await Promise.all(
    names.map(async (name) => {
      const store = transaction.objectStore(name)
      const indexes = Array.from(store.indexNames, (indexName) => {
        const index = store.index(indexName)
        return {
          name: indexName,
          keyPath: index.keyPath,
          unique: index.unique,
          multiEntry: index.multiEntry
        }
      })
      const [keys, values] = await Promise.all([answer(store.getAllKeys()), answer(store.getAll())])
      return {
        name,
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
        indexes,
        keys,
        values
      }
    })
  )
  await finished
  return stores
}

/** A new database of the same version and stores as the old one, holding what it held. */
async function writeCopy(name: string, version: number, stores: StoreShape[]): Promise<void> {
  const opening = indexedDB.open(name, version)
  opening.addEventListener('upgradeneeded', () => {
    for (const shape of stores) {
      const store = opening.result.createObjectStore(shape.name, {
        keyPath: shape.keyPath,
        autoIncrement: shape.autoIncrement
      })
      for (const index of shape.indexes)
        store.createIndex(index.name, index.keyPath, {
          unique: index.unique,
          multiEntry: index.multiEntry
        })
    }
  })
  const database = await answer(opening)
  try {
    if (stores.length === 0) return
    const transaction = database.transaction(
      stores.map((shape) => shape.name),
      'readwrite'
    )
    for (const shape of stores) {
      const store = transaction.objectStore(shape.name)
      shape.values.forEach((value, index) => {
        // A store with its keys inside its values takes them from there.
        if (shape.keyPath === null) store.put(value, shape.keys[index])
        else store.put(value)
      })
    }
    await done(transaction)
  } finally {
    database.close()
  }
}

/** Copies the database `from` to `to`, then deletes `from`. */
async function moveDatabase(from: string, to: string): Promise<void> {
  const database = await answer(indexedDB.open(from))
  let stores: StoreShape[]
  const { version } = database
  try {
    stores = await readStores(database)
  } finally {
    database.close()
  }
  await writeCopy(to, version, stores)
  await answer(indexedDB.deleteDatabase(from))
}

async function moveDatabases(): Promise<void> {
  // An engine that cannot list its databases keeps them where they are.
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return
  const known = await indexedDB.databases()
  const names = new Set(known.flatMap((entry) => (entry.name ? [entry.name] : [])))
  for (const name of names) {
    if (!name.startsWith(DATABASE_FROM)) continue
    const renamed = DATABASE_TO + name.slice(DATABASE_FROM.length)
    if (names.has(renamed)) continue
    await moveDatabase(name, renamed).catch((error: unknown) => {
      console.warn(`[storage] could not move ${name} to ${renamed}:`, error)
    })
  }
}

/** This page's localStorage and sessionStorage, where it has them. */
function pageStorages(): Storage[] {
  return [
    typeof localStorage === 'undefined' ? null : localStorage,
    typeof sessionStorage === 'undefined' ? null : sessionStorage
  ].filter((storage): storage is Storage => storage !== null)
}

/**
 * Moves what this browser kept under the old name, in `storages` (the page's own by default) and
 * its IndexedDB; never holds the app back for long.
 */
export async function moveRenamedStorage(storages: Storage[] = pageStorages()): Promise<void> {
  try {
    for (const storage of storages) moveKeys(storage)
  } catch (error) {
    console.warn('[storage] could not move kept settings to their new names:', error)
  }
  const moved = moveDatabases().catch((error: unknown) => {
    console.warn('[storage] could not move kept databases to their new names:', error)
  })
  await Promise.race([moved, sleep(MOVE_WAIT_MS)])
}
