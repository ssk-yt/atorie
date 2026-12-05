import type { GeoPosition } from '@open-pencil/scene-graph/geo-logo'

/** A number as Python's `format(n, '.{precision}g')` writes it, which the prototype's messages use. */
export function formatG(n: number, precision = 6): string {
  if (Number.isNaN(n)) return 'nan'
  if (!Number.isFinite(n)) return n > 0 ? 'inf' : '-inf'
  if (n === 0) return Object.is(n, -0) ? '-0' : '0'
  const p = Math.max(precision, 1)
  const [mantissa, exponentText] = n.toExponential(p - 1).split('e')
  const exponent = Number(exponentText)
  if (exponent < -4 || exponent >= p) {
    const digits = stripZeros(mantissa)
    const sign = exponent < 0 ? '-' : '+'
    return `${digits}e${sign}${String(Math.abs(exponent)).padStart(2, '0')}`
  }
  return stripZeros(n.toFixed(Math.max(p - 1 - exponent, 0)))
}

function stripZeros(text: string): string {
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text
}

/** A position as the prototype prints it, `x,y` to four significant digits. */
export function formatPosition(p: GeoPosition): string {
  return `${formatG(p[0], 4)},${formatG(p[1], 4)}`
}
