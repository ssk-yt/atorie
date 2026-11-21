/**
 * The runtime a code layer's frame runs before the layer's own code (fork, docs/03 §7.3), bundled
 * into the frame as `ofl.ts?script`. It gives the code `ofl` (parameters, size, frames, seeking),
 * plays and pauses the frame's CSS and Web Animations, reports console output and errors, and
 * takes the frame's still. It talks to the app over the port the app hands it once it loads.
 */
import * as v from 'valibot'

import { svgDataURL } from '@open-pencil/scene-graph/images'

import {
  CODE_LAYER_CONNECT,
  codeLayerHostMessageSchema,
  type CodeLayerFrameMessage,
  type CodeLayerHostMessage
} from './schema'

type Params = Record<string, number | boolean | string>
type Size = { width: number; height: number }

const paramListeners: ((params: Params) => void)[] = []
const resizeListeners: ((size: Size) => void)[] = []
const seekListeners: ((atMs: number) => void)[] = []
const frameListeners: ((atMs: number) => void)[] = []
let captureHook: (() => string | Promise<string>) | null = null

let port: MessagePort | null = null
let params: Params = {}
let size: Size = { width: innerWidth, height: innerHeight }
let initialized = false
let loaded = document.readyState === 'complete'
let waiting = false
let readied = false
let playing = false
let speed = 1
let loop = true
let clock = 0
let lastFrame = 0
let startTimer: ReturnType<typeof setTimeout> | undefined
/** How long one cycle of the code's own frames runs, when it says. */
let durationMs: number | null = null

/** What the frame said before the app connected, such as an error while the page loaded. */
const held: CodeLayerFrameMessage[] = []

function send(message: CodeLayerFrameMessage) {
  if (port) port.postMessage(message)
  else if (held.length < 100) held.push(message)
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.stack ?? value.message
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/* --- console and errors --- */
for (const level of ['log', 'warn', 'error'] as const) {
  const original = console[level].bind(console)
  console[level] = (...args: unknown[]) => {
    send({ type: 'log', level, args: args.map(stringify).map((text) => text.slice(0, 2000)) })
    original(...args)
  }
}
addEventListener('error', (event: ErrorEvent) => {
  const stack = event.error instanceof Error ? event.error.stack : undefined
  send({ type: 'error', message: event.message, stack })
})
addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
  send({ type: 'error', message: stringify(event.reason) })
})

/* --- parameters --- */
function applyParams() {
  const style = document.documentElement.style
  for (const [name, value] of Object.entries(params)) {
    style.setProperty(
      `--p-${name}`,
      typeof value === 'boolean' ? (value ? '1' : '0') : String(value)
    )
  }
  for (const listener of paramListeners) listener(params)
}

/* --- time: the frame's animations and the code's own frames --- */
const animations = () => document.getAnimations()

function setTime(atMs: number) {
  clock = atMs
  for (const animation of animations()) animation.currentTime = atMs
  for (const listener of frameListeners) listener(atMs)
}

function pauseAll() {
  clearTimeout(startTimer)
  playing = false
  for (const animation of animations()) animation.pause()
}

function tick(now: number) {
  if (!playing) return
  clock += (now - lastFrame) * speed
  lastFrame = now
  const cycle = durationMs
  const ended = cycle !== null && clock >= cycle
  if (ended) clock = loop ? clock % cycle : cycle
  for (const listener of frameListeners) listener(clock)
  // Without a loop it stops on its last frame.
  if (ended && !loop) pauseAll()
  else requestAnimationFrame(tick)
}

function play(options: { speed: number; loop: boolean; delayMs: number }) {
  pauseAll()
  speed = options.speed
  loop = options.loop
  for (const animation of animations()) {
    animation.playbackRate = speed
    animation.effect?.updateTiming({ iterations: loop ? Infinity : 1 })
  }
  startTimer = setTimeout(() => {
    playing = true
    for (const animation of animations()) animation.play()
    lastFrame = performance.now()
    requestAnimationFrame(tick)
  }, options.delayMs)
}

/* --- the still --- */
const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve())
  })

/** The frame's one canvas when it draws everything there, as a script animation does. */
function onlyCanvas(): HTMLCanvasElement | null {
  const visible = [...document.body.children].filter(
    (element) => !(element instanceof HTMLScriptElement) && !(element instanceof HTMLStyleElement)
  )
  const [first] = visible
  return visible.length === 1 && first instanceof HTMLCanvasElement ? first : null
}

/**
 * The page as an SVG `foreignObject`: each element carries its computed style at this moment,
 * since an image of the markup would start its animations from the beginning, and canvases
 * become their pictures.
 */
function snapshotSVG(): string {
  const clone = document.documentElement.cloneNode(true)
  if (!(clone instanceof HTMLElement)) throw new Error('Nothing to capture')
  const source = [document.documentElement, ...document.documentElement.querySelectorAll('*')]
  const copies = [clone, ...clone.querySelectorAll('*')]
  source.forEach((element, index) => {
    const copy = copies[index]
    if (!(copy instanceof HTMLElement || copy instanceof SVGElement)) return
    const computed = getComputedStyle(element)
    let text = ''
    for (const property of computed) text += `${property}:${computed.getPropertyValue(property)};`
    copy.setAttribute('style', text)
    if (element instanceof HTMLCanvasElement && copy instanceof HTMLCanvasElement) {
      const image = document.createElement('img')
      image.setAttribute('src', element.toDataURL())
      image.setAttribute('style', text)
      copy.replaceWith(image)
    }
  })
  for (const script of clone.querySelectorAll('script')) script.remove()
  const still = document.createElement('style')
  still.textContent = '*{animation:none!important;transition:none!important}'
  clone.querySelector('head')?.append(still)
  const markup = new XMLSerializer().serializeToString(clone)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`
}

async function rasterize(svg: string, scale: number): Promise<string> {
  const image = new Image()
  image.src = svgDataURL(svg)
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(size.width * scale))
  canvas.height = Math.max(1, Math.round(size.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No 2D canvas here')
  context.scale(scale, scale)
  context.drawImage(image, 0, 0, size.width, size.height)
  // Throws where the engine taints a canvas an SVG with foreignObject was drawn on.
  return canvas.toDataURL('image/png')
}

async function capture(atMs: number, scale: number) {
  const wasPlaying = playing
  pauseAll()
  setTime(atMs)
  await nextFrame()
  await nextFrame()
  try {
    const canvas = onlyCanvas()
    if (captureHook) send({ type: 'captured', data: await captureHook(), method: 'canvas' })
    else if (canvas)
      send({ type: 'captured', data: canvas.toDataURL('image/png'), method: 'canvas' })
    else
      send({ type: 'captured', data: await rasterize(snapshotSVG(), scale), method: 'iframe-svg' })
  } catch (error) {
    send({ type: 'captured', error: stringify(error) })
  }
  if (wasPlaying) play({ speed, loop, delayMs: 0 })
}

/* --- ready --- */
function maybeReady() {
  if (readied || !initialized || !loaded || waiting) return
  readied = true
  send({ type: 'ready' })
}

addEventListener('load', () => {
  loaded = true
  maybeReady()
})

function handle(message: CodeLayerHostMessage) {
  switch (message.type) {
    case 'init':
      params = message.params
      size = message.size
      initialized = true
      applyParams()
      // Stopped at its first frame until the app plays it.
      pauseAll()
      setTime(0)
      maybeReady()
      return
    case 'setParams':
      params = { ...params, ...message.patch }
      applyParams()
      return
    case 'resize':
      size = message.size
      for (const listener of resizeListeners) listener(size)
      return
    case 'play':
      play(message)
      return
    case 'pause':
      pauseAll()
      return
    case 'seek':
      pauseAll()
      setTime(message.atMs)
      for (const listener of seekListeners) listener(message.atMs)
      return
    case 'capture':
      void capture(message.atMs, message.scale)
      return
    case 'dispose':
      pauseAll()
      port?.close()
      port = null
  }
}

addEventListener('message', (event: MessageEvent<unknown>) => {
  const received = event.ports.at(0)
  if (event.data !== CODE_LAYER_CONNECT || !received || port) return
  port = received
  port.onmessage = ({ data }: MessageEvent<unknown>) => {
    const message = v.safeParse(codeLayerHostMessageSchema, data)
    if (message.success) handle(message.output)
  }
  for (const message of held.splice(0)) port.postMessage(message)
})

/** What a layer's code reaches as `ofl`. */
const ofl = {
  get params(): Params {
    return params
  },
  get size(): Size {
    return size
  },
  get playing(): boolean {
    return playing
  },
  onParams(listener: (params: Params) => void) {
    paramListeners.push(listener)
    if (initialized) listener(params)
  },
  onResize(listener: (size: Size) => void) {
    resizeListeners.push(listener)
  },
  onSeek(listener: (atMs: number) => void) {
    seekListeners.push(listener)
  },
  /** Called each frame while playing, and once on every seek, with the time in ms. */
  onFrame(listener: (atMs: number) => void, options?: { durationMs?: number }) {
    frameListeners.push(listener)
    if (options?.durationMs) durationMs = options.durationMs
    listener(clock)
  },
  /** Supplies the still: a PNG data URL, for code that draws somewhere the runtime cannot see. */
  onCapture(hook: () => string | Promise<string>) {
    captureHook = hook
  },
  /** Holds `ready` until `ofl.ready()`, for code that loads something first. */
  wait() {
    waiting = true
  },
  ready() {
    waiting = false
    maybeReady()
  }
}

Object.assign(globalThis, { ofl })
