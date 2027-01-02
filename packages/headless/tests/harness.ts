import * as Y from 'yjs'

import { cloudChecksum, type CloudAPIClient } from '@open-pencil/cloud/client'
import {
  COLLAB_ACTIONS,
  createRelayClientAssembler,
  decodeRelayClientFrame,
  decodeRoomUpdate,
  encodeSyncReply,
  MAX_COLLAB_MESSAGE_BYTES,
  RELAY_CLOSE,
  RELAY_HEARTBEAT,
  RELAY_SERVER_PEER,
  relayServerMessages,
  type CollaborationTicket,
  type RelayServerFrame
} from '@open-pencil/cloud/contract'

const LIMIT = MAX_COLLAB_MESSAGE_BYTES

/** One peer's socket to a `FakeRelay`, answering as a browser's `WebSocket` does. */
class FakeSocket extends EventTarget {
  readyState: number = WebSocket.CONNECTING
  binaryType = 'arraybuffer'
  readonly assembler = createRelayClientAssembler(() => LIMIT)

  constructor(
    private readonly relay: FakeRelay,
    readonly peerId: string
  ) {
    super()
    queueMicrotask(() => {
      this.readyState = WebSocket.OPEN
      this.dispatchEvent(new Event('open'))
    })
  }

  send(data: string | Uint8Array) {
    if (this.readyState !== WebSocket.OPEN) return
    const copy = typeof data === 'string' ? data : data.slice()
    queueMicrotask(() => this.relay.receive(this, copy))
  }

  deliver(data: string | Uint8Array<ArrayBuffer>) {
    if (this.readyState !== WebSocket.OPEN) return
    this.dispatchEvent(
      new MessageEvent('message', { data: typeof data === 'string' ? data : data.slice().buffer })
    )
  }

  close(code = 1000, reason = '') {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.relay.sockets.delete(this)
    queueMicrotask(() => this.dispatchEvent(new CloseEvent('close', { code, reason })))
  }
}

/** A room as the Cloud's relay keeps it: its document, the peers in it, and what they send. */
export class FakeRelay {
  readonly room = new Y.Doc()
  readonly sockets = new Set<FakeSocket>()
  /** Whether it hears nothing, as over a connection a sleeping computer lost. */
  silent = false
  /** The most an update may carry, past which it turns the peer away as the relay does. */
  limit = LIMIT
  private peers = 0

  readonly createSocket = (): WebSocket => {
    this.peers += 1
    this.silent = false
    const socket = new FakeSocket(this, `peer-${this.peers}`)
    this.sockets.add(socket)
    return socket as never
  }

  private send(socket: FakeSocket, frame: RelayServerFrame) {
    for (const message of relayServerMessages(frame)) socket.deliver(message)
  }

  private message(socket: FakeSocket, namespace: string, payload: Uint8Array) {
    this.send(socket, { type: 'message', namespace, from: RELAY_SERVER_PEER, payload })
  }

  receive(socket: FakeSocket, data: string | Uint8Array) {
    if (this.silent) return
    if (typeof data === 'string') {
      if (data === RELAY_HEARTBEAT.ping) socket.deliver(RELAY_HEARTBEAT.pong)
      return
    }
    const assembled = socket.assembler.push(data)
    if (assembled.type !== 'frame') return
    const frame = decodeRelayClientFrame(assembled.data)
    if (frame?.type === 'auth')
      this.send(socket, { type: 'welcome', peerId: socket.peerId, peers: [RELAY_SERVER_PEER] })
    if (frame?.type !== 'message') return
    if (frame.namespace === COLLAB_ACTIONS.syncStep1) {
      this.message(socket, COLLAB_ACTIONS.syncReply, encodeSyncReply(this.room, frame.payload))
      this.message(socket, COLLAB_ACTIONS.syncStep1, Y.encodeStateVector(this.room))
    } else if (frame.namespace === COLLAB_ACTIONS.yjsUpdate)
      this.apply(frame.payload, false, socket)
    else if (frame.namespace === COLLAB_ACTIONS.syncReply) this.apply(frame.payload, true, socket)
  }

  /** Takes an update into the room and passes it on, as the relay does with a peer's edit. */
  apply(payload: Uint8Array, compressed: boolean, from?: FakeSocket) {
    if (payload.byteLength > this.limit) {
      from?.close(RELAY_CLOSE.messageTooLarge, 'Collaboration message is too large')
      return
    }
    const update = decodeRoomUpdate(payload, { limit: LIMIT, compressed })
    if (!update) return
    Y.applyUpdateV2(this.room, update)
    for (const other of this.sockets)
      if (other !== from) this.message(other, COLLAB_ACTIONS.yjsUpdate, update)
  }

  closeAll(code: number) {
    for (const socket of this.sockets) socket.close(code)
  }
}

export function ticket(options: Partial<CollaborationTicket> = {}): CollaborationTicket {
  return {
    token: 'ticket',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    roomId: 'cloud:doc:0',
    permission: 'edit',
    serverURL: 'ws://relay.test',
    relayHeartbeat: true,
    ...options
  } as CollaborationTicket
}

/** A Cloud holding one document's stored file, whose tickets lead to a `FakeRelay`. */
export async function cloudWith(
  bytes: Uint8Array,
  options: Partial<CollaborationTicket> = {},
  revision = () => 'r1',
  /** Whether it gives a document that outgrew its room one of its changes, on this relay. */
  changesRoom: FakeRelay | null = null
): Promise<CloudAPIClient> {
  let changed: Partial<CollaborationTicket> = {}
  const checksum = await cloudChecksum(bytes)
  const url = URL.createObjectURL(new Blob([bytes.slice()]))
  return {
    getDocument: async () => ({
      document: { id: 'doc', name: 'Stored name', kind: 'design' },
      revisionId: revision(),
      byteSize: bytes.byteLength,
      checksum,
      download: { url, method: 'GET', headers: {} },
      images: []
    }),
    getCollaborationTicket: async () => ticket({ ...options, ...changed }),
    startChangesRoom: async () => {
      if (!changesRoom) throw new Error('The server has no such rooms')
      changed = { roomFormat: 'changes', roomId: 'cloud:doc:1' }
      changesRoom.limit = LIMIT
    }
  } as Partial<Record<keyof CloudAPIClient, unknown>> as CloudAPIClient
}
