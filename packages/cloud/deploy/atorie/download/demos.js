// The page's animations: code layers Atorie's own `animator` agent made, each a page of its own in
// a sandboxed frame, told what to play by messages. They follow the system's theme, and a demo runs
// only while it is seen.

const dark = matchMedia('(prefers-color-scheme: dark)')
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
/** Where a demo rests for someone who asked for less motion: its work is done by then. */
const RESTING_MS = 5400

/** When the name's animation has come back to the title. */
const TITLE_BACK_MS = 3700

const ready = new Set()
const tell = (frame, message) => frame.contentWindow.postMessage(message, '*')

function layer(name) {
  const frame = document.createElement('iframe')
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.src = `/download/layers/${name}.html${dark.matches ? '' : '#light'}`
  return frame
}

function demo(box) {
  const button = box.parentNode.querySelector('.pp')
  let frame = null
  let seen = false
  let paused = calm
  const fit = () => frame?.style.setProperty('--k', String(box.offsetWidth / 760))
  const run = () => {
    if (ready.has(frame)) tell(frame, { cmd: seen && !paused ? 'play' : 'pause' })
    button.title = paused ? '再生' : '一時停止'
    button.setAttribute('aria-label', button.title)
    button.innerHTML = `<svg class="i"><use href="#${paused ? 'pl2' : 'pa'}"/></svg>`
  }
  button.addEventListener('click', () => {
    paused = !paused
    run()
  })
  new IntersectionObserver(
    ([entry]) => {
      seen = entry.isIntersecting
      run()
    },
    { threshold: 0.35 }
  ).observe(box)
  new ResizeObserver(fit).observe(box)
  return {
    load() {
      frame?.remove()
      frame = layer(box.dataset.ly)
      box.append(frame)
      fit()
    },
    owns: (source) => frame?.contentWindow === source,
    start() {
      ready.add(frame)
      tell(frame, { cmd: 'pause', at: calm ? RESTING_MS : 0 })
      run()
    }
  }
}

/** The heading's own animation: the full name draws together into "Atorie". */
function nameAnimation(heading, again) {
  let frame = null
  const fit = () =>
    frame?.style.setProperty(
      '--k',
      String(Number.parseFloat(getComputedStyle(heading).fontSize) / 64)
    )
  let telling = 0
  // What stands under the title waits for the animation to end on it (page.css).
  const play = () => {
    const block = heading.parentNode
    block.classList.remove('told')
    clearTimeout(telling)
    telling = setTimeout(() => block.classList.add('told'), TITLE_BACK_MS)
    tell(frame, { cmd: 'play', at: 0, loop: false })
  }
  again.addEventListener('click', () => {
    if (ready.has(frame)) play()
  })
  addEventListener('resize', fit)
  return {
    load() {
      if (calm) return
      frame?.remove()
      heading.classList.remove('live')
      frame = layer('name')
      frame.id = 'nm'
      again.before(frame)
      fit()
    },
    owns: (source) => frame?.contentWindow === source,
    start() {
      ready.add(frame)
      heading.classList.add('live')
      play()
    }
  }
}

export function startAnimations() {
  const parts = [
    ...[...document.querySelectorAll('.ly')].map(demo),
    nameAnimation(document.querySelector('#h1'), document.querySelector('#again'))
  ]
  addEventListener('message', ({ source, data }) => {
    if (data?.ready) parts.find((part) => part.owns(source))?.start()
  })
  const load = () => {
    for (const part of parts) part.load()
  }
  dark.addEventListener('change', load)
  load()
}
