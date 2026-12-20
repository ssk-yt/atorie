import { AppClosedError, RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  registerFrameSchema,
  rpcRequestSchema,
  rpcResponseSchema,
  type RPCResponse
} from '#threads/protocol/schema'
import type { ServerWebSocket } from 'bun'
import * as v from 'valibot'

import { DEADLINE_MS } from '@open-pencil/std/timing'

/**
 * The most a frame from the app may hold, which hello tells it: a whole conversation is one frame
 * (`data.lines.load`), as is an attachment of 20 MB in base64 (`data.blob.get`). Past it, the
 * connection closes.
 */
export const MAX_FRAME_BYTES = 64 * 1024 * 1024

/** A method handler; what it returns (or resolves to) is the JSON-RPC result, what it throws as RPCError its error. */
export type MethodHandler = (params: unknown, connection: Connection) => unknown

/** One app tab connected to this Companion. */
export interface Connection {
  readonly id: number
  /** Sends a notification (a JSON-RPC request without an id) to this tab. */
  notify(method: string, params: unknown): void
  /** Asks this tab something (`data.*`, 03 §2.5) and resolves with its answer. */
  request(method: string, params: unknown): Promise<unknown>
}

type SocketData = { id: number; registered: boolean }

export interface CompanionServerOptions {
  token: string
  methods: ReadonlyMap<string, MethodHandler>
  /** 0 picks a free port. */
  port?: number
  /** How long a tab may take to answer a request; a phone on a slow line takes longer. */
  requestMs?: number
  onConnect?: (connection: Connection) => void
  onDisconnect?: (connection: Connection) => void
}

export interface CompanionServer {
  readonly port: number
  stop(): Promise<void>
}

const jsonFrameSchema = v.pipe(v.string(), v.parseJson())

function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a)
  const right = new TextEncoder().encode(b)
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index]
  return difference === 0
}

/**
 * The WebSocket the app connects to, on 127.0.0.1 only. A connection must first send the token
 * the ready line printed; until then every other frame closes it. After that, frames are
 * JSON-RPC 2.0 requests answered by `methods` (03 §2.1).
 */
export function startCompanionServer(options: CompanionServerOptions): CompanionServer {
  let nextId = 1
  let nextRequestId = 1
  const connections = new Map<number, Connection>()
  const waiting = new Map<
    string,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
      socketId: number
    }
  >()

  function send(socket: ServerWebSocket<SocketData>, frame: RPCResponse | Record<string, unknown>) {
    socket.send(JSON.stringify(frame))
  }

  async function answer(
    socket: ServerWebSocket<SocketData>,
    connection: Connection,
    frame: unknown
  ) {
    const request = v.safeParse(rpcRequestSchema, frame)
    if (!request.success) {
      send(socket, {
        jsonrpc: '2.0',
        id: null,
        error: { code: RPC_ERROR.invalidRequest, message: 'Not a JSON-RPC request' }
      })
      return
    }
    const { id, method, params } = request.output
    const handler = options.methods.get(method)
    if (!handler) {
      send(socket, {
        jsonrpc: '2.0',
        id,
        error: { code: RPC_ERROR.methodNotFound, message: `No method ${method}` }
      })
      return
    }
    try {
      const result = await handler(params, connection)
      send(socket, { jsonrpc: '2.0', id, result: result ?? null })
    } catch (error) {
      const known = error instanceof RPCError
      if (!known) process.stderr.write(`[threads] ${method} failed: ${String(error)}\n`)
      send(socket, {
        jsonrpc: '2.0',
        id,
        error: known
          ? {
              code: error.code,
              message: error.message,
              ...(error.data === undefined ? {} : { data: error.data })
            }
          : { code: -32603, message: 'Internal error' }
      })
    }
  }

  const server = Bun.serve<SocketData>({
    hostname: '127.0.0.1',
    port: options.port ?? 0,
    fetch(request, server) {
      if (server.upgrade(request, { data: { id: nextId++, registered: false } })) return undefined
      return new Response('Atorie threads Companion', { status: 426 })
    },
    websocket: {
      maxPayloadLength: MAX_FRAME_BYTES,
      close(socket) {
        const connection = connections.get(socket.data.id)
        connections.delete(socket.data.id)
        for (const [id, pending] of waiting) {
          if (pending.socketId !== socket.data.id) continue
          waiting.delete(id)
          clearTimeout(pending.timer)
          pending.reject(new AppClosedError())
        }
        if (connection) options.onDisconnect?.(connection)
      },
      async message(socket, message) {
        const parsed = v.safeParse(
          jsonFrameSchema,
          typeof message === 'string' ? message : new TextDecoder().decode(message)
        )
        if (!socket.data.registered) {
          const register = parsed.success ? v.safeParse(registerFrameSchema, parsed.output) : null
          if (!register?.success || !constantTimeEqual(register.output.token, options.token)) {
            socket.close(4401, 'Unauthorized')
            return
          }
          socket.data.registered = true
          const connection: Connection = {
            id: socket.data.id,
            notify: (method, params) => send(socket, { jsonrpc: '2.0', method, params }),
            request: (method, params) => {
              // Asked of a tab that left: no answer would come.
              if (!connections.has(socket.data.id)) return Promise.reject(new AppClosedError())
              const id = `c${nextRequestId++}`
              return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                  waiting.delete(id)
                  reject(new Error(`The app did not answer ${method}`))
                }, options.requestMs ?? DEADLINE_MS.request)
                waiting.set(id, { resolve, reject, timer, socketId: socket.data.id })
                send(socket, { jsonrpc: '2.0', id, method, params })
              })
            }
          }
          connections.set(socket.data.id, connection)
          send(socket, { type: 'registered' })
          options.onConnect?.(connection)
          return
        }
        const connection = connections.get(socket.data.id)
        if (!connection) return
        if (!parsed.success) {
          send(socket, {
            jsonrpc: '2.0',
            id: null,
            error: { code: RPC_ERROR.parse, message: 'Not JSON' }
          })
          return
        }
        // An answer to something the Companion asked, or a request of the app's.
        const response = v.safeParse(rpcResponseSchema, parsed.output)
        if (
          response.success &&
          typeof response.output.id === 'string' &&
          waiting.has(response.output.id)
        ) {
          const pending = waiting.get(response.output.id)
          waiting.delete(response.output.id)
          if (!pending) return
          clearTimeout(pending.timer)
          if ('error' in response.output) {
            const { code, message, data } = response.output.error
            pending.reject(new RPCError(code, message, data))
          } else pending.resolve(response.output.result)
          return
        }
        await answer(socket, connection, parsed.output)
      }
    }
  })

  return {
    port: server.port ?? 0,
    async stop() {
      await server.stop(true)
    }
  }
}
