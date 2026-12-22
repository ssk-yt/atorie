// The mark as something to edit: five points and a stroke width make its shape and the guides
// around it, dragged by hand or moved with the arrow keys, with undo.

const $ = (selector) => document.querySelector(selector)
const $$ = (selector) => [...document.querySelectorAll(selector)]
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** p: apex, f: left foot, c and r: the bowl, nx: the nib's tip, k: scale. */
const ORIGINAL = {
  px: 100.92,
  py: 13,
  fx: 42.32,
  fy: 174,
  cx: 183.02,
  cy: 145,
  r: 32,
  nx: 0,
  k: 1,
  col: '#e8553a'
}
const POINTS = [
  ['apex', '頂点'],
  ['foot', '左足'],
  ['loop', '輪の中心'],
  ['rad', '輪の大きさ'],
  ['nib', 'ペン先']
]
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

function set(target, attributes) {
  const node = typeof target === 'string' ? $(target) : target
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
}

function bounds(m) {
  const half = 13 * m.k
  const reach = m.r + half
  return {
    left: Math.min(m.nx, m.fx - half, m.px - half),
    top: Math.min(m.py - half, m.cy - reach, m.fy - half),
    right: Math.max(m.cx + reach, m.px + half, m.fx + half),
    bottom: Math.max(m.fy + half, m.cy + reach, m.py + half)
  }
}

/** The mark with one point moved from where it was at `from`, within what still reads as an A. */
function movePoint(name, from, dx, dy) {
  const m = { ...from }
  const half = 13 * from.k
  if (name === 'apex') {
    m.px = clamp(from.px + dx, -50, 280)
    m.py = clamp(from.py + dy, -55, from.cy - from.r - half * 2.6)
  } else if (name === 'foot') {
    m.fx = clamp(from.fx + dx, -50, from.cx)
    m.fy = clamp(from.fy + dy, from.cy - from.r + half * 2, 275)
  } else if (name === 'loop') {
    m.cx = clamp(from.cx + dx, from.nx + 60 * from.k, 265)
    m.cy = clamp(
      from.cy + dy,
      from.py + from.r + half * 2.6,
      Math.min(250, from.fy + from.r - half * 2)
    )
  } else if (name === 'rad') {
    m.r = clamp(from.r + dx, half + 1, Math.min(80, from.cy - from.py - half * 2.6))
    m.cy = from.cy + (m.r - from.r)
  } else if (name === 'nib') {
    m.nx = clamp(from.nx + dx, -64, Math.min(from.cx - 60 * from.k, from.fx + 10))
  }
  return m
}

/** Scaled from the corner across from the one dragged, `start` to `now`. */
function scaleFrom(corner, from, start, now) {
  const box = bounds(from)
  const ox = corner % 2 ? box.left : box.right
  const oy = corner > 1 ? box.top : box.bottom
  const wanted =
    Math.hypot(now.x - ox, now.y - oy) / Math.max(1, Math.hypot(start.x - ox, start.y - oy))
  const f = clamp(wanted, 0.35 / from.k, 1.45 / from.k)
  const x = (value) => ox + (value - ox) * f
  const y = (value) => oy + (value - oy) * f
  return {
    ...from,
    px: x(from.px),
    py: y(from.py),
    fx: x(from.fx),
    fy: y(from.fy),
    cx: x(from.cx),
    cy: y(from.cy),
    nx: x(from.nx),
    r: from.r * f,
    k: from.k * f
  }
}

function moveAll(from, dx, dy) {
  const box = bounds(from)
  const x = clamp(dx, -66 - box.left, 296 - box.right)
  const y = clamp(dy, -60 - box.top, 285 - box.bottom)
  return {
    ...from,
    px: from.px + x,
    py: from.py + y,
    fx: from.fx + x,
    fy: from.fy + y,
    cx: from.cx + x,
    cy: from.cy + y,
    nx: from.nx + x
  }
}

function guideLine(x1, y1, x2, y2, offset) {
  const length = Math.hypot(x2 - x1, y2 - y1) || 1
  const u = (x2 - x1) / length
  const v = (y2 - y1) / length
  const past = 46
  const from = `${x1 - v * offset - u * past} ${y1 + u * offset - v * past}`
  const to = `${x2 - v * offset + u * past} ${y2 + u * offset + v * past}`
  return `<path class="g" d="M${from}L${to}"/>`
}

const guideCircle = (x, y, r) => `<circle class="g" cx="${x}" cy="${y}" r="${Math.max(r, 0)}"/>`

/** Draws the mark and its guides; `bar` is the height of the crossbar's middle. */
function drawShape(m, bar) {
  const { k } = m
  const width = 26 * k
  const half = width / 2
  // Where the right leg leaves the bowl, along the tangent from the apex.
  const distance = Math.max(Math.hypot(m.px - m.cx, m.py - m.cy), m.r + 0.1)
  const angle = Math.atan2(m.py - m.cy, m.px - m.cx) - Math.acos(m.r / distance)
  const tx = m.cx + m.r * Math.cos(angle)
  const ty = m.cy + m.r * Math.sin(angle)
  const turn = 2 * Math.PI
  const sweep = (((angle + Math.PI / 2) % turn) + turn) % turn
  const neck = m.nx + 15.92 * k
  set('#la', {
    d: `M${neck} ${bar}H${m.cx}A${m.r} ${m.r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${tx} ${ty}L${m.px} ${m.py}`,
    stroke: m.col,
    'stroke-width': width
  })
  set('#lb', { d: `M${m.px} ${m.py}L${m.fx} ${m.fy}`, stroke: m.col, 'stroke-width': width })
  set('#nib', {
    d: `M${m.nx} ${bar - 1.5 * k}L${neck} ${bar - half}h.5v${width}h-.5L${m.nx} ${bar + 1.5 * k}Z`,
    fill: m.col
  })
  // The crossbar parts around the left leg, and the nib has its slit.
  const legX = (y) => m.px + ((m.fx - m.px) * (y - m.py)) / (m.fy - m.py || 0.01)
  const above = bar - width * 0.85
  const below = bar + width * 0.85
  const crosses = bar > Math.min(m.py, m.fy) && bar < Math.max(m.py, m.fy)
  set('#gap', {
    d: crosses ? `M${legX(above)} ${above}L${legX(below)} ${below}` : 'M0 0',
    'stroke-width': width + 16 * k
  })
  set('#sl', { d: `M${m.nx - 1} ${bar}H${m.nx + 22 * k}`, 'stroke-width': 3 * k })
  set('#ho', { cx: m.nx + 23.92 * k, cy: bar, r: 3 * k })
  const lines = [
    [m.px, m.py, m.fx, m.fy],
    [m.px, m.py, tx, ty],
    [m.nx, bar, m.cx + m.r, bar]
  ].flatMap((line) => [guideLine(...line, half), guideLine(...line, -half)])
  $('#gs').innerHTML = [
    ...lines,
    guideCircle(m.cx, m.cy, m.r + half),
    guideCircle(m.cx, m.cy, m.r - half),
    guideCircle(m.px, m.py, half),
    guideCircle(m.fx, m.fy, half)
  ].join('')
}

/** The editable mark: `name` above its box, `caption` under it until its shape changes. */
export function createLogo({ name, caption, onChange }) {
  const svg = $('#ed')
  let mark = { ...ORIGINAL }
  const past = []

  $('#tg').textContent = name
  $('#ui').insertAdjacentHTML(
    'beforeend',
    [0, 1, 2, 3]
      .map((corner) => `<rect class="cn${corner % 3 ? ' r' : ''}" data-c="${corner}"/>`)
      .join('') +
      POINTS.map(
        ([id, label]) =>
          `<circle class="hit" data-n="${id}"/><circle class="nd" data-n="${id}" tabindex="0" role="button" aria-label="${label}。矢印キーで移動"/>`
      ).join('')
  )

  function draw() {
    const m = mark
    const bar = m.cy - m.r
    drawShape(m, bar)
    // The box and its handles keep their size on the screen, whatever the mark's.
    const scale = svg.getScreenCTM()?.a || 1
    const px = (value) => value / scale
    const box = bounds(m)
    const x0 = box.left - px(8)
    const y0 = box.top - px(8)
    const x1 = box.right + px(8)
    const y1 = box.bottom + px(8)
    set('#bx', { x: x0, y: y0, width: x1 - x0, height: y1 - y0 })
    set('#tg', { x: x0, y: y0 - px(10), 'font-size': px(13) })
    const untouched = same({ ...m, col: '' }, { ...ORIGINAL, col: '' })
    const size = `${Math.round(box.right - box.left)} × ${Math.round(box.bottom - box.top)}`
    const pill = px(untouched ? 92 : 84)
    $('#pt').textContent = (untouched && caption) || size
    set('#pt', { x: (x0 + x1) / 2, y: y1 + px(28.5), 'font-size': px(12) })
    set('#pl', {
      x: (x0 + x1) / 2 - pill / 2,
      y: y1 + px(12),
      width: pill,
      height: px(24),
      rx: px(4)
    })
    $$('.cn').forEach((handle, corner) =>
      set(handle, {
        x: (corner % 2 ? x1 : x0) - px(4.5),
        y: (corner > 1 ? y1 : y0) - px(4.5),
        width: px(9),
        height: px(9)
      })
    )
    const places = {
      apex: [m.px, m.py],
      foot: [m.fx, m.fy],
      loop: [m.cx, m.cy],
      rad: [m.cx + m.r, m.cy],
      nib: [m.nx, bar]
    }
    for (const point of $$('[data-n]')) {
      const [cx, cy] = places[point.dataset.n]
      set(point, { cx, cy, r: px(point.classList.contains('hit') ? 18 : 5) })
    }
    for (const swatch of $$('.sw'))
      swatch.setAttribute('aria-pressed', String(swatch.dataset.col === m.col))
    $('#undo').disabled = past.length === 0
    $('#reset').disabled = same(m, ORIGINAL)
  }

  function show(next) {
    mark = next
    draw()
    onChange()
  }
  /** Takes a finished change, `before` being what undo goes back to. */
  function commit(before, next) {
    if (!same(before, next)) past.push(before)
    show(next)
  }
  const undo = () => {
    if (past.length) show(past.pop())
  }

  svg.addEventListener('pointerdown', (event) => {
    const { n: point, c: corner } = event.target.dataset
    if ((!point && corner === undefined && !event.target.closest('#body')) || event.button) return
    event.preventDefault()
    svg.classList.remove('play')
    const from = { ...mark }
    const toMark = svg.getScreenCTM().inverse()
    const at = (e) => new DOMPoint(e.clientX, e.clientY).matrixTransform(toMark)
    const start = at(event)
    svg.setPointerCapture(event.pointerId)
    $('#canvas').classList.add('drag')
    $('#span').classList.add('now')
    if (point) $(`.nd[data-n=${point}]`).focus({ preventScroll: true })
    const move = (e) => {
      const now = at(e)
      const dx = now.x - start.x
      const dy = now.y - start.y
      if (point) show(movePoint(point, from, dx, dy))
      else if (corner !== undefined) show(scaleFrom(Number(corner), from, start, now))
      else show(moveAll(from, dx, dy))
    }
    const end = () => {
      svg.removeEventListener('pointermove', move)
      svg.removeEventListener('pointerup', end)
      svg.removeEventListener('pointercancel', end)
      $('#canvas').classList.remove('drag')
      $('#span').classList.remove('now')
      commit(from, mark)
    }
    svg.addEventListener('pointermove', move)
    svg.addEventListener('pointerup', end)
    svg.addEventListener('pointercancel', end)
  })
  svg.addEventListener('keydown', (event) => {
    const point = event.target.dataset?.n
    const direction = ARROWS[event.key]
    if (!point || !direction) return
    event.preventDefault()
    const step = event.shiftKey ? 10 : 1
    commit(mark, movePoint(point, mark, direction[0] * step, direction[1] * step))
  })
  $('#undo').addEventListener('click', undo)
  $('#reset').addEventListener('click', () => commit(mark, { ...ORIGINAL }))
  $('.tools').addEventListener('click', (event) => {
    const col = event.target.closest('.sw')?.dataset.col
    if (col) commit(mark, { ...mark, col })
  })
  addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key !== 'z' || !past.length)
      return
    event.preventDefault()
    undo()
  })

  return { draw }
}
