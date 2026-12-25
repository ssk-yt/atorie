import { execFileSync } from 'node:child_process'
import { freemem, totalmem } from 'node:os'

/** How long macOS may take to answer before its memory counts as unknown. */
const ASK_MS = 1000

/** What macOS answers: the share of its memory programs can still have, in percent. */
function macMemoryLevel(): string {
  return execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'], {
    encoding: 'utf8',
    timeout: ASK_MS,
    stdio: ['ignore', 'pipe', 'ignore']
  })
}

/**
 * The bytes a Mac can still give to programs. `freemem()` counts only pages holding nothing, which
 * macOS keeps near zero by filling memory with files it can drop at once, so a Mac with gigabytes
 * to spare looked full and no run ever started. One that does not answer holds no run back.
 */
export function macAvailableMemory(level = macMemoryLevel, total = totalmem()): number {
  try {
    const percent = Number.parseInt(level(), 10)
    return percent >= 0 && percent <= 100 ? (total * percent) / 100 : Infinity
  } catch {
    return Infinity
  }
}

/** The bytes this machine can still give to programs. */
export function availableMemory(): number {
  return process.platform === 'darwin' ? macAvailableMemory() : freemem()
}
