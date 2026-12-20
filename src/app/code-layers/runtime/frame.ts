import * as v from 'valibot'

import type { CodeLayer, ParamValue } from '@open-pencil/scene-graph/code-layers'
import { parseDataURL } from '@open-pencil/scene-graph/images'
import { createDeferred } from '@open-pencil/std/async'
import { errorMessage } from '@open-pencil/std/errors'
import { DEADLINE_MS, SECOND_MS, withDeadline } from '@open-pencil/std/timing'

import { loadSandboxedFrame } from '@/app/code/frame-page'

import { codeLayerDocument } from './document'
import {
  CODE_LAYER_CONNECT,
  codeLayerFrameMessageSchema,
  type CodeLayerFrameMessage,
  type CodeLayerHostMessage
} from './schema'

/** How long a layer's code has to load and say it is ready: the runtime contract (03 §1.3). */
export const READY_DEADLINE_MS = 3 * SECOND_MS
/** How long taking a still may take: two frames to settle, then drawing it. */
const CAPTURE_DEADLINE_MS = 5 * SECOND_MS
/** How many lines of a frame's console the app keeps, for the agent that wrote the code. */
const LOG_LINES = 50

export interface CodeLayerLog {
  level: 'log' | 'warn' | 'error'
  text: string
}

export type CodeLayerStill =
  | { ok: true; bytes: Uint8Array; method: 'iframe-svg' | 'canvas' }
  | { ok: false; error: string }

/** A code layer running in its sandboxed frame, and how the app drives it. */
export interface CodeLayerFrame {
  element: HTMLIFrameElement
  /** Resolves once the code is ready; rejects with why it is not, or after the deadline. */
  ready: Promise<void>
  logs: CodeLayerLog[]
  setParams(patch: Record<string, ParamValue>): void
  resize(size: { width: number; height: number }): void
  play(options: { speed: number; loop: boolean; delayMs: number }): void
  pause(): void
  seek(atMs: number): void
  capture(atMs: number, scale: number): Promise<CodeLayerStill>
  dispose(): void
}

function prefersReducedMotion(): boolean {
  return matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Starts `layer`'s code in a frame inside `container`, at `size`, stopped at its first frame.
 * The frame has an opaque origin (`sandbox="allow-scripts"`), so it reaches nothing of the app;
 * only the port the app hands it carries messages, and every one is parsed.
 */
export function mountCodeLayerFrame(
  container: HTMLElement,
  layer: Pick<CodeLayer, 'code' | 'importmapOrigins' | 'params'>,
  size: { width: number; height: number },
  handlers: { onError?: (message: string) => void } = {}
): CodeLayerFrame {
  const element = document.createElement('iframe')
  element.setAttribute('aria-hidden', 'true')
  element.tabIndex = -1
  element.style.cssText = `border:0;display:block;width:${size.width}px;height:${size.height}px;pointer-events:none;background:transparent`

  const channel = new MessageChannel()
  const logs: CodeLayerLog[] = []
  const loaded = createDeferred<undefined>()
  const readied = createDeferred<undefined>()
  let captured: ((message: Extract<CodeLayerFrameMessage, { type: 'captured' }>) => void) | null =
    null
  let disposed = false

  const send = (message: CodeLayerHostMessage) => {
    if (!disposed) channel.port1.postMessage(message)
  }
  const remember = (log: CodeLayerLog) => {
    logs.push(log)
    if (logs.length > LOG_LINES) logs.shift()
  }

  channel.port1.onmessage = ({ data }: MessageEvent<unknown>) => {
    const parsed = v.safeParse(codeLayerFrameMessageSchema, data)
    if (!parsed.success) return
    const message = parsed.output
    switch (message.type) {
      case 'ready':
        readied.resolve(undefined)
        return
      case 'error':
        remember({ level: 'error', text: message.stack ?? message.message })
        // An error before the code is ready breaks the contract; after, it is only logged.
        readied.reject(new Error(message.message))
        handlers.onError?.(message.message)
        return
      case 'log':
        remember({ level: message.level, text: message.args.join(' ') })
        return
      case 'captured':
        captured?.(message)
    }
  }

  element.addEventListener(
    'load',
    () => {
      loaded.resolve(undefined)
      send({
        type: 'init',
        params: { ...layer.params },
        size,
        reducedMotion: prefersReducedMotion()
      })
    },
    { once: true }
  )
  loadSandboxedFrame(element, codeLayerDocument(layer), {
    hello: CODE_LAYER_CONNECT,
    port: channel.port2
  })
  container.append(element)

  // The code's own time starts once the page it goes into has come from the server.
  const ready: Promise<void> = withDeadline(DEADLINE_MS.request, () => loaded.promise)
    .catch(() => {
      throw new Error('The page the code runs in did not load')
    })
    .then(() => withDeadline(READY_DEADLINE_MS, () => readied.promise))
    .then(
      () => undefined,
      (error: unknown) => {
        throw error instanceof Error && error.name === 'TimeoutError'
          ? new Error(`The code did not call ofl.ready() within ${READY_DEADLINE_MS / SECOND_MS} s`)
          : error
      }
    )
  // A frame nobody awaits does not report an unhandled rejection.
  ready.catch(() => undefined)

  async function capture(atMs: number, scale: number): Promise<CodeLayerStill> {
    const reply = createDeferred<Extract<CodeLayerFrameMessage, { type: 'captured' }>>()
    captured = reply.resolve
    send({ type: 'capture', atMs, scale })
    try {
      const message = await withDeadline(CAPTURE_DEADLINE_MS, () => reply.promise)
      if (!message.data) return { ok: false, error: message.error ?? 'No still was taken' }
      const url = parseDataURL(message.data)
      if (url?.mimeType !== 'image/png') return { ok: false, error: 'The still was not a PNG' }
      return { ok: true, bytes: url.bytes, method: message.method ?? 'iframe-svg' }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    } finally {
      captured = null
    }
  }

  return {
    element,
    ready,
    logs,
    setParams: (patch) => send({ type: 'setParams', patch }),
    resize: (next) => {
      element.style.width = `${next.width}px`
      element.style.height = `${next.height}px`
      send({ type: 'resize', size: next })
    },
    play: (options) => send({ type: 'play', ...options }),
    pause: () => send({ type: 'pause' }),
    seek: (atMs) => send({ type: 'seek', atMs }),
    capture,
    dispose: () => {
      send({ type: 'dispose' })
      disposed = true
      channel.port1.close()
      element.remove()
    }
  }
}
