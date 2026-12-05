/*
 * Distance transforms and morphology on pixel masks (fork, docs/03 §1.6), for `geo_lint`'s
 * thin-part check: what the prototype did with scipy's `distance_transform_edt`,
 * `binary_opening` with a disc, and `label`, in O(pixels).
 */

const FAR = 1e20

/** Felzenszwalb–Huttenlocher: the lower envelope of parabolas over one row or column, in place. */
function envelope1D(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0
  v[0] = 0
  z[0] = -Infinity
  z[1] = Infinity
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    while (s <= z[k]) {
      k--
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]
  }
}

/**
 * The squared distance from each pixel to the nearest pixel where `seed` is 1 (0 on the seeds);
 * far beyond the image where there is none.
 */
export function squaredDistance(seed: Uint8Array, width: number, height: number): Float64Array {
  const out = new Float64Array(width * height)
  for (let i = 0; i < out.length; i++) out[i] = seed[i] ? 0 : FAR
  const n = Math.max(width, height)
  const f = new Float64Array(n)
  const d = new Float64Array(n)
  const v = new Int32Array(n)
  const z = new Float64Array(n + 1)
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = out[y * width + x]
    envelope1D(f, height, d, v, z)
    for (let y = 0; y < height; y++) out[y * width + x] = d[y]
  }
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) f[x] = out[row + x]
    envelope1D(f, width, d, v, z)
    for (let x = 0; x < width; x++) out[row + x] = d[x]
  }
  return out
}

/** The complement of a mask. */
export function inverted(mask: Uint8Array): Uint8Array {
  const out = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) out[i] = mask[i] ? 0 : 1
  return out
}

/**
 * `mask` opened with a disc of radius `radius` (the pixels within it): what a disc that stays
 * inside the mask can reach. Pixels beyond the image count as neither.
 */
export function opened(
  mask: Uint8Array,
  inside: Float64Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const r2 = radius * radius
  const eroded = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) eroded[i] = mask[i] && inside[i] > r2 ? 1 : 0
  const reach = squaredDistance(eroded, width, height)
  const out = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) out[i] = mask[i] && reach[i] <= r2 ? 1 : 0
  return out
}

/** The 4-connected pieces of a mask, each as its pixel indices. */
export function components(mask: Uint8Array, width: number, height: number): Int32Array[] {
  const seen = new Uint8Array(mask.length)
  const stack = new Int32Array(mask.length)
  const out: Int32Array[] = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue
    const piece: number[] = []
    let top = 0
    stack[top++] = start
    seen[start] = 1
    while (top > 0) {
      const i = stack[--top]
      piece.push(i)
      const x = i % width
      const y = (i - x) / width
      const around = [
        x > 0 ? i - 1 : -1,
        x < width - 1 ? i + 1 : -1,
        y > 0 ? i - width : -1,
        y < height - 1 ? i + width : -1
      ]
      for (const j of around) {
        if (j === -1 || !mask[j] || seen[j]) continue
        seen[j] = 1
        stack[top++] = j
      }
    }
    out.push(Int32Array.from(piece))
  }
  return out
}

/**
 * How many separate stretches of `kept` border on `piece` (8-connected among themselves). A
 * sliver shaved off a corner borders the rest along one stretch; a narrow neck, between two.
 */
export function contacts(
  piece: Int32Array,
  kept: Uint8Array,
  width: number,
  height: number
): number {
  const touching = new Set<number>()
  for (const i of piece) {
    const x = i % width
    if (x > 0 && kept[i - 1]) touching.add(i - 1)
    if (x < width - 1 && kept[i + 1]) touching.add(i + 1)
    if (i >= width && kept[i - width]) touching.add(i - width)
    if (i < width * (height - 1) && kept[i + width]) touching.add(i + width)
  }
  let stretches = 0
  const stack: number[] = []
  for (const start of touching) {
    stretches++
    touching.delete(start)
    stack.push(start)
    while (stack.length > 0) {
      const i = stack.pop() as number
      const x = i % width
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy * width + dx
          if (x + dx < 0 || x + dx >= width || !touching.has(j)) continue
          touching.delete(j)
          stack.push(j)
        }
      }
    }
  }
  return stretches
}
