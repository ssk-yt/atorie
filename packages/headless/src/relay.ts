import * as awarenessProtocol from 'y-protocols/awareness'
import * as Y from 'yjs'

import {
  COLLAB_ACTIONS,
  createRelayServerAssembler,
  decodeRelayServerFrame,
  decodeRoomUpdate,
  encodeSyncReply,
  MAX_COLLAB_MESSAGE_BYTES,
  RELAY_CLOSE,
  RELAY_FORWARDING_BYTES,
  RELAY_HEARTBEAT,
  RELAY_SERVER_PEER,
  relayClientMessages,
  type CollaborationTicket,
  type RelayClientFrame
} from '@open-pencil/cloud/contract'
import { errorMessage } from '@open-pencil/std/errors'
import { BACKOFF, backoffDelay, MINUTE_MS, SECOND_MS } from '@open-pencil/std/timing'

/*
 * A Cloud room's connection for a process with no page: what `src/app/collab/transport/cloud.ts`
 * and `src/app/collab/room/connection.ts` do in a tab, without presence of others, voice, or the
 * page's lifecycle.
 */

const HEARTBEAT_INTERVAL_MS = 20 * SECOND_MS
/** How long an open socket may stay silent when asked, before it is taken for a dead one. */
const PROBE_TIMEOUT_MS = 3 * SECOND_MS
const TICKET_REFRESH_LEAD_MS = MINUTE_MS
const MINIMUM_REFRESH_MS = 5 * SECOND_MS

/** The document, or one edit of it, is more than its live room holds. */
export class RoomTooLargeError extends Error {
  override readonly name = 'RoomTooLargeError'
  constructor(
    message: string,
    readonly roomId: string
  ) {
    super(message)
  }
}

/** Closes after which connecting again cannot help. */
const FINAL_CLOSE_CODES = new Set<number>([
  RELAY_CLOSE.unauthorized,
  RELAY_CLOSE.roomFull,
  RELAY_CLOSE.messageTooLarge,
  RELAY_CLOSE.protocol
])

type Ticket = Pick<
  CollaborationTicket,
  'token' | 'expiresAt' | 'roomId' | 'permission' | 'readOnly' | 'serverURL' | 'relayHeartbeat'
>

export type RelayRoomOptions = {
  ydoc: Y.Doc
  awareness: awarenessProtocol.Awareness
  /** The ticket just issued, presented first. */
  ticket: Ticket
  /** Issues a fresh ticket, on connecting again and before the current one expires. */
  nextTicket: () => Promise<Ticket>
  /**
   * The room is over for this peer: the document was restored to a version, access to it changed,
   * or the relay turned it away. Opening the document again joins whatever room it has now.
   */
  onEnded: (reason: string) => void
  createSocket?: (url: string) => WebSocket
  reconnectDelayMs?: (attempt: number) => number
}

export type RelayRoom = {
  /**
   * Resolves once the document is as everyone sees it now and what this peer wrote has left it:
   * the relay has answered its state, and still answers. Rejects when it does not within
   * `timeoutMs`, or the room has ended.
   */
  current: (timeoutMs: number) => Promise<void>
  /**
   * Resolves once the relay has taken what this peer sent before, and rejects with a
   * `RoomTooLargeError` when it was more than the room holds. A ping cannot tell: the relay's host
   * answers it while the room is still reading.
   */
  taken: (timeoutMs: number) => Promise<void>
  /** Leaves once what was written is on its way. */
  leave: () => Promise<void>
}

/** Whether a ticket still opens the room the first one did, with the same rights in it. */
function keepsRoom(first: Ticket, next: Ticket): boolean {
  return (
    next.roomId === first.roomId &&
    next.permission === first.permission &&
    next.readOnly === first.readOnly
  )
}

export function joinRelayRoom(options: RelayRoomOptions): RelayRoom {
  const { ydoc, awareness, ticket: first } = options
  const serverURL = first.serverURL
  if (!serverURL) throw new Error('This Cloud server has no live rooms')
  const createSocket = options.createSocket ?? ((url: string) => new WebSocket(url))
  const reconnectDelay =
    options.reconnectDelayMs ?? ((attempt: number) => backoffDelay(attempt, BACKOFF.reconnect))
  let unused: Ticket | null = first
  let socket: WebSocket | null = null
  let synced = false
  let ended: Error | null = null
  let left = false
  let attempt = 0
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const waiting = new Set<{ done: () => void; fail: (error: Error) => void }>()
  /** What to call when the open socket next answers a ping. */
  let onPong: (() => void) | null = null

  function send(frame: RelayClientFrame) {
    if (socket?.readyState !== WebSocket.OPEN) return
    for (const message of relayClientMessages(frame)) socket.send(message)
  }
  const message = (namespace: string, payload: Uint8Array, target: string | null = null) =>
    send({ type: 'message', namespace, target, payload })

  function stopTimers() {
    clearTimeout(refreshTimer)
    clearTimeout(reconnectTimer)
    clearInterval(heartbeat)
  }

  function end(error: Error) {
    if (ended !== null || left) return
    ended = error
    stopTimers()
    socket?.close(1000)
    socket = null
    for (const wait of waiting) wait.fail(error)
    waiting.clear()
    options.onEnded(error.message)
  }

  async function ticket(): Promise<Ticket | null> {
    const next = unused ?? (await options.nextTicket())
    unused = null
    return keepsRoom(first, next) ? next : null
  }

  function scheduleRefresh(current: Ticket) {
    clearTimeout(refreshTimer)
    const delay = Date.parse(current.expiresAt) - Date.now() - TICKET_REFRESH_LEAD_MS
    refreshTimer = setTimeout(() => void refresh(), Math.max(MINIMUM_REFRESH_MS, delay))
  }

  async function refresh() {
    const owner = socket
    try {
      const next = await ticket()
      if (left || socket !== owner) return
      if (!next) {
        end(new Error('The document moved to another room'))
        return
      }
      send({ type: 'auth', token: next.token })
      scheduleRefresh(next)
    } catch {
      // The relay drops this peer when the ticket expires, and connecting again asks for another.
      if (!left && socket === owner)
        refreshTimer = setTimeout(() => void refresh(), MINIMUM_REFRESH_MS)
    }
  }

  function applyRemote(data: Uint8Array, compressed: boolean): boolean {
    try {
      const update = decodeRoomUpdate(data, { limit: MAX_COLLAB_MESSAGE_BYTES, compressed })
      if (!update) return false
      Y.applyUpdateV2(ydoc, update, 'remote')
      return true
    } catch (error) {
      process.stderr.write(`[atorie] dropped an update: ${errorMessage(error)}\n`)
      return false
    }
  }

  function greet(peerId: string) {
    message(COLLAB_ACTIONS.syncStep1, Y.encodeStateVector(ydoc), peerId)
    message(
      COLLAB_ACTIONS.awareness,
      awarenessProtocol.encodeAwarenessUpdate(awareness, [awareness.clientID]),
      peerId
    )
  }

  function receive(namespace: string, from: string, payload: Uint8Array) {
    if (namespace === COLLAB_ACTIONS.yjsUpdate) applyRemote(payload, false)
    else if (namespace === COLLAB_ACTIONS.syncStep1)
      message(COLLAB_ACTIONS.syncReply, encodeSyncReply(ydoc, payload), from)
    else if (namespace === COLLAB_ACTIONS.syncReply) {
      if (!applyRemote(payload, true) || from !== RELAY_SERVER_PEER) return
      synced = true
      for (const wait of waiting) wait.done()
      waiting.clear()
    }
  }

  function handleFrame(data: Uint8Array) {
    const frame = decodeRelayServerFrame(data)
    if (frame?.type === 'welcome') {
      attempt = 0
      for (const peerId of frame.peers) greet(peerId)
    } else if (frame?.type === 'join') greet(frame.peerId)
    else if (frame?.type === 'message') receive(frame.namespace, frame.from, frame.payload)
  }

  function reconnect() {
    if (left || ended !== null) return
    reconnectTimer = setTimeout(() => void connect(), reconnectDelay(attempt))
    attempt += 1
  }

  function beat(current: WebSocket) {
    let answered = true
    clearInterval(heartbeat)
    if (first.relayHeartbeat)
      heartbeat = setInterval(() => {
        if (current.readyState !== WebSocket.OPEN) return
        // A socket that lost its way stays open and silent: give it up and connect again.
        if (!answered) {
          drop(current)
          current.close(1000)
          return
        }
        answered = false
        current.send(RELAY_HEARTBEAT.ping)
      }, HEARTBEAT_INTERVAL_MS)
    return () => {
      answered = true
    }
  }

  /** Forgets a socket that closed or stopped answering, and connects again. */
  function drop(current: WebSocket) {
    if (socket !== current) return
    socket = null
    synced = false
    clearTimeout(refreshTimer)
    clearInterval(heartbeat)
    reconnect()
  }

  async function connect() {
    let issued: Ticket | null
    try {
      issued = await ticket()
    } catch {
      reconnect()
      return
    }
    if (left || ended !== null) return
    if (!issued) {
      end(new Error('The document moved to another room'))
      return
    }
    const joined = issued
    const current = createSocket(serverURL as string)
    current.binaryType = 'arraybuffer'
    socket = current
    const answered = beat(current)
    const assembler = createRelayServerAssembler(
      () => MAX_COLLAB_MESSAGE_BYTES + RELAY_FORWARDING_BYTES
    )
    current.addEventListener('open', () => {
      if (socket !== current) return
      send({ type: 'auth', token: joined.token })
      scheduleRefresh(joined)
    })
    current.addEventListener('message', (event: MessageEvent<ArrayBuffer | string>) => {
      if (socket !== current) return
      if (typeof event.data === 'string') {
        if (event.data === RELAY_HEARTBEAT.pong) {
          answered()
          onPong?.()
        }
        return
      }
      const assembled = assembler.push(new Uint8Array(event.data))
      if (assembled.type === 'frame') handleFrame(assembled.data)
      // An unreadable frame leaves this peer behind the room; connecting again syncs it.
      else if (assembled.type !== 'partial') current.close(1000)
    })
    current.addEventListener('close', (event) => {
      if (socket !== current) return
      if (event.code === RELAY_CLOSE.restored)
        end(new Error('The document was restored to a version'))
      else if (FINAL_CLOSE_CODES.has(event.code)) {
        const reason = `The Cloud turned the connection away: ${event.reason || event.code}`
        const tooLarge = event.code === RELAY_CLOSE.messageTooLarge
        end(tooLarge ? new RoomTooLargeError(reason, options.ticket.roomId) : new Error(reason))
      } else drop(current)
    })
  }

  const onUpdate = (update: Uint8Array, origin: unknown) => {
    // Edits made while disconnected reach the relay when it asks for this peer's state.
    if (origin !== 'remote') message(COLLAB_ACTIONS.yjsUpdate, update)
  }
  ydoc.on('updateV2', onUpdate)
  void connect()

  // Read anew after each wait, during which either may change.
  const isSynced = () => synced
  function assertOpen() {
    if (ended !== null) throw ended
  }

  /** Resolves on the relay's next answer to this peer's state. */
  function nextSync(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const wait = {
        done: () => {
          clearTimeout(timer)
          resolve()
        },
        fail: (error: Error) => {
          clearTimeout(timer)
          reject(error)
        }
      }
      const timer = setTimeout(() => {
        waiting.delete(wait)
        reject(new Error('Atorie Cloud is not answering'))
      }, timeoutMs)
      waiting.add(wait)
    })
  }

  /**
   * Whether the open socket still answers. One left open by a computer that slept does not, and
   * what the room changed meanwhile never reached it. The answer follows everything sent before.
   */
  function answers(current: WebSocket): Promise<boolean> {
    if (!first.relayHeartbeat) return Promise.resolve(true)
    return new Promise((resolve) => {
      const settle = (answered: boolean) => {
        clearTimeout(timer)
        onPong = null
        resolve(answered)
      }
      const timer = setTimeout(() => settle(false), PROBE_TIMEOUT_MS)
      onPong = () => settle(true)
      current.send(RELAY_HEARTBEAT.ping)
    })
  }

  return {
    async current(timeoutMs) {
      assertOpen()
      const open = socket
      if (synced && open?.readyState === WebSocket.OPEN) {
        if (await answers(open)) return
        drop(open)
        open.close(1000)
      }
      assertOpen()
      if (!isSynced()) await nextSync(timeoutMs)
    },
    async taken(timeoutMs) {
      assertOpen()
      synced = false
      message(COLLAB_ACTIONS.syncStep1, Y.encodeStateVector(ydoc), RELAY_SERVER_PEER)
      await nextSync(timeoutMs)
    },
    async leave() {
      if (left) return
      left = true
      stopTimers()
      ydoc.off('updateV2', onUpdate)
      const current = socket
      socket = null
      if (!current || current.readyState !== WebSocket.OPEN) return
      // The closing handshake follows everything sent before it.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2 * SECOND_MS)
        current.addEventListener('close', () => {
          clearTimeout(timer)
          resolve()
        })
        current.close(1000)
      })
    }
  }
}
