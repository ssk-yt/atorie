/*
 * Levenberg–Marquardt for the trace's fit (fork, docs/03 §1.6). The unknowns come in blocks of
 * three around a closed outline, and each residual touches a few neighbouring blocks, so the
 * normal equations are banded once the blocks are ordered 0, m−1, 1, m−2, … (which brings the
 * outline's two ends together); they are solved by banded Cholesky in time linear in the outline.
 * Derivatives are central differences, group by group, over the few unknowns each group touches.
 */

export interface ResidualGroup {
  /** The blocks of three unknowns these residuals depend on. */
  blocks: readonly number[]
  count: number
  residuals: (x: Float64Array, out: Float64Array, offset: number) => void
}

export interface Problem {
  size: number
  /** How many blocks of three unknowns. */
  blocks: number
  groups: readonly ResidualGroup[]
}

const MAX_ITERATIONS = 100
const F_TOLERANCE = 1e-8
const X_TOLERANCE = 1e-8

/** Where block b sits in the banded order. */
function blockPosition(b: number, m: number): number {
  return b < m / 2 ? 2 * b : 2 * (m - 1 - b) + 1
}

function residualCount(problem: Problem): number {
  let n = 0
  for (const group of problem.groups) n += group.count
  return n
}

function evaluate(problem: Problem, x: Float64Array, out: Float64Array): number {
  let offset = 0
  for (const group of problem.groups) {
    group.residuals(x, out, offset)
    offset += group.count
  }
  let cost = 0
  for (let i = 0; i < offset; i++) cost += out[i] * out[i]
  return cost / 2
}

/** A symmetric banded matrix: `at(i, d)` is the entry (i, i − d). */
class Band {
  readonly data: Float64Array

  constructor(
    readonly n: number,
    readonly width: number
  ) {
    this.data = new Float64Array(n * (width + 1))
  }

  index(i: number, d: number) {
    return i * (this.width + 1) + d
  }

  /**
   * Solve (this + diag(shift)) h = rhs by Cholesky, in place of a copy; null when it is not
   * positive definite.
   */
  solve(shift: Float64Array, rhs: Float64Array): Float64Array | null {
    const { n, width } = this
    const w1 = width + 1
    const l = this.data.slice()
    for (let i = 0; i < n; i++) l[i * w1] += shift[i]
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - width)
      for (let j = lo; j <= i; j++) {
        let sum = l[i * w1 + (i - j)]
        const from = Math.max(lo, j - width)
        for (let k = from; k < j; k++) sum -= l[i * w1 + (i - k)] * l[j * w1 + (j - k)]
        if (j === i) {
          if (!(sum > 0)) return null
          l[i * w1] = Math.sqrt(sum)
        } else {
          l[i * w1 + (i - j)] = sum / l[j * w1]
        }
      }
    }
    const y = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      let sum = rhs[i]
      for (let k = Math.max(0, i - width); k < i; k++) sum -= l[i * w1 + (i - k)] * y[k]
      y[i] = sum / l[i * w1]
    }
    const h = new Float64Array(n)
    for (let i = n - 1; i >= 0; i--) {
      let sum = y[i]
      for (let k = i + 1; k <= Math.min(n - 1, i + width); k++) sum -= l[k * w1 + (k - i)] * h[k]
      h[i] = sum / l[i * w1]
    }
    return h
  }
}

/** The normal matrix JᵀJ, in banded order, and the gradient Jᵀr. */
function normalEquations(
  problem: Problem,
  x: Float64Array,
  r: Float64Array,
  order: Int32Array,
  width: number
) {
  const band = new Band(problem.size, width)
  const gradient = new Float64Array(problem.size)
  let offset = 0
  for (const group of problem.groups) {
    const vars: number[] = []
    for (const b of new Set(group.blocks)) vars.push(3 * b, 3 * b + 1, 3 * b + 2)
    const count = group.count
    const plus = new Float64Array(count)
    const minus = new Float64Array(count)
    const jac = new Float64Array(count * vars.length)
    for (const [v, at] of vars.entries()) {
      const keep = x[at]
      const step = 1e-6 * Math.max(1, Math.abs(keep))
      x[at] = keep + step
      group.residuals(x, plus, 0)
      x[at] = keep - step
      group.residuals(x, minus, 0)
      x[at] = keep
      for (let i = 0; i < count; i++) jac[i * vars.length + v] = (plus[i] - minus[i]) / (2 * step)
    }
    for (let i = 0; i < count; i++) {
      const row = i * vars.length
      for (const [a, va] of vars.entries()) {
        const ja = jac[row + a]
        if (ja === 0) continue
        const pa = order[va]
        gradient[pa] += ja * r[offset + i]
        for (const [b, vb] of vars.entries()) {
          const pb = order[vb]
          if (pb > pa) continue
          band.data[band.index(pa, pa - pb)] += ja * jac[row + b]
        }
      }
    }
    offset += count
  }
  return { band, gradient }
}

/** The unknowns minimising the residuals' sum of squares, from `x0`, until `deadline` (ms). */
export function solveLeastSquares(
  problem: Problem,
  x0: Float64Array,
  deadline = Infinity
): { x: Float64Array; truncated: boolean } {
  const m = problem.blocks
  const order = new Int32Array(problem.size)
  for (let v = 0; v < problem.size; v++)
    order[v] = 3 * blockPosition(Math.floor(v / 3), m) + (v % 3)
  const width = Math.min(problem.size - 1, 14)
  const n = residualCount(problem)
  let x = x0.slice()
  let r = new Float64Array(n)
  let cost = evaluate(problem, x, r)
  let lambda = -1
  let nu = 2
  const scale = new Float64Array(problem.size)
  const trial = new Float64Array(n)
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    if (performance.now() > deadline) return { x, truncated: true }
    const { band, gradient } = normalEquations(problem, x, r, order, width)
    let largest = 0
    for (let i = 0; i < problem.size; i++) {
      const d = band.data[band.index(i, 0)]
      scale[i] = Math.max(scale[i], d, 1e-12)
      largest = Math.max(largest, d)
    }
    if (lambda < 0) lambda = 1e-3 * Math.max(largest, 1e-12)
    let accepted = false
    let step = 0
    let size = 0
    const before = cost
    const descent = gradient.map((g) => -g)
    const shift = new Float64Array(problem.size)
    for (let attempt = 0; attempt < 30 && !accepted; attempt++) {
      for (let i = 0; i < problem.size; i++) shift[i] = lambda * scale[i]
      const h = band.solve(shift, descent)
      if (!h) {
        lambda *= nu
        nu *= 2
        continue
      }
      const next = x.slice()
      step = 0
      size = 0
      for (let v = 0; v < problem.size; v++) {
        next[v] += h[order[v]]
        step += h[order[v]] ** 2
        size += x[v] ** 2
      }
      const nextCost = evaluate(problem, next, trial)
      let predicted = 0
      for (let i = 0; i < problem.size; i++) predicted += h[i] * (shift[i] * h[i] - gradient[i])
      predicted /= 2
      const rho = predicted > 0 ? (cost - nextCost) / predicted : -1
      if (rho > 0) {
        x = next
        r = trial.slice()
        cost = nextCost
        lambda *= Math.max(1 / 3, 1 - (2 * rho - 1) ** 3)
        nu = 2
        accepted = true
      } else {
        lambda *= nu
        nu *= 2
      }
    }
    if (!accepted) break
    if (before - cost <= F_TOLERANCE * before) break
    if (Math.sqrt(step) <= X_TOLERANCE * (Math.sqrt(size) + X_TOLERANCE)) break
  }
  return { x, truncated: false }
}
