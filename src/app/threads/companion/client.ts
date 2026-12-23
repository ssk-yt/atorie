import * as v from 'valibot'

import { errorMessage } from '@open-pencil/std/errors'
import { DEADLINE_MS } from '@open-pencil/std/timing'
import {
  RPC_ERROR,
  RPCError,
  rpcRequestSchema,
  rpcResponseSchema
} from '@open-pencil/threads/protocol'

import { companionFrameBytes } from '@/app/threads/live/carry'

/** A notification from the Companion: a JSON-RPC request without an id (03 §2.6). */
const notificationSchema = v.object({
  jsonrpc: v.literal('2.0'),
  method: v.string(),
  params: v.optional(v.unknown())
})
const registeredSchema = v.object({ type: v.literal('registered') })
const frameSchema = v.pipe(v.string(), v.parseJson())

/** How the app answers one of the Companion's requests (`data.*`, 03 §2.5). */
export type RequestHandler = (params: unknown) => Promise<unknown>

export interface CompanionClient {
  /**
   * Calls a method and resolves with its result; rejects with RPCError when it answers one, and
   * when it takes longer than `waitMs`.
   */
  request(method: string, params?: unknown, waitMs?: number): Promise<unknown>
  /** Listens to one notification method; returns a function that stops listening. */
  on(method: string, listener: (params: unknown) => void): () => void
  close(): void
}

/**
 * Opens one WebSocket to the Companion, registers with its token, and speaks JSON-RPC 2.0 over
 * it (03 §2.1). Resolves once registered; rejects if the Companion refuses or is not there.
 */
export function connectCompanion(
  url: string,
  token: string,
  onClose: (code: number) => void,
  handlers: Readonly<Partial<Record<string, RequestHandler>>> = {}
): Promise<CompanionClient> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    let nextId = 1
    let registered = false
    const pending = new Map<
      number,
      {
        resolve: (value: unknown) => void
        reject: (error: Error) => void
        timer: ReturnType<typeof setTimeout>
      }
    >()
    const listeners = new Map<string, Set<(params: unknown) => void>>()

    const client: CompanionClient = {
      request(method, params, waitMs = DEADLINE_MS.request) {
        const id = nextId++
        return new Promise((resolveRequest, rejectRequest) => {
          const timer = setTimeout(() => {
            pending.delete(id)
            rejectRequest(new Error(`${method} timed out`))
          }, waitMs)
          pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer })
          socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
        })
      },
      on(method, listener) {
        const set = listeners.get(method) ?? new Set()
        set.add(listener)
        listeners.set(method, set)
        return () => set.delete(listener)
      },
      close: () => socket.close()
    }

    /** Answers a request of the Companion's with its handler's result, or with an error. */
    async function answer(id: string | number, method: string, params: unknown) {
      const handler = handlers[method]
      if (!handler) {
        socket.send(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            error: { code: RPC_ERROR.methodNotFound, message: `No method ${method}` }
          })
        )
        return
      }
      try {
        const frame = JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: (await handler(params)) ?? null
        })
        // The Companion closes the connection on a frame past its limit, and every run with it.
        if (new TextEncoder().encode(frame).length > companionFrameBytes())
          throw new Error(`The answer to ${method} is too large for this Companion`)
        socket.send(frame)
      } catch (error) {
        // A refusal the handler meant, such as a lock another run holds or a copy out of step
        // with its room (03 §2.3), keeps its code and data for the Companion to act on.
        const refusal =
          error instanceof RPCError
            ? {
                code: error.code,
                message: error.message,
                ...(error.data === undefined ? {} : { data: error.data })
              }
            : { code: RPC_ERROR.invalidInput, message: errorMessage(error) }
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, error: refusal }))
      }
    }

    socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'register', token })))
    socket.addEventListener('error', () => {
      if (!registered) reject(new Error('Could not reach the Companion'))
    })
    socket.addEventListener('close', (event) => {
      for (const { reject: rejectRequest, timer } of pending.values()) {
        clearTimeout(timer)
        rejectRequest(new Error('The Companion connection closed'))
      }
      pending.clear()
      if (!registered)
        reject(
          new Error(
            event.code === 4401
              ? 'The Companion refused the token'
              : 'Could not reach the Companion'
          )
        )
      else onClose(event.code)
    })
    socket.addEventListener('message', (event) => {
      const frame = v.safeParse(frameSchema, typeof event.data === 'string' ? event.data : '')
      if (!frame.success) return
      if (!registered) {
        if (v.is(registeredSchema, frame.output)) {
          registered = true
          resolve(client)
        }
        return
      }
      const request = v.safeParse(rpcRequestSchema, frame.output)
      if (request.success) {
        void answer(request.output.id, request.output.method, request.output.params)
        return
      }
      const response = v.safeParse(rpcResponseSchema, frame.output)
      if (response.success && typeof response.output.id === 'number') {
        const waiting = pending.get(response.output.id)
        if (!waiting) return
        pending.delete(response.output.id)
        clearTimeout(waiting.timer)
        if ('error' in response.output) {
          const { code, message, data } = response.output.error
          waiting.reject(new RPCError(code, message, data))
        } else waiting.resolve(response.output.result)
        return
      }
      const notification = v.safeParse(notificationSchema, frame.output)
      if (notification.success) {
        for (const listener of listeners.get(notification.output.method) ?? [])
          listener(notification.output.params)
      }
    })
  })
}
