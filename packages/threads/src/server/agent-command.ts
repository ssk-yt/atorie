import { constants } from 'node:fs'
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'

import { errorMessage } from '@open-pencil/std/errors'

/*
 * The program a person's own coding agent starts for headless Atorie (`atorie mcp`, fork, docs/03):
 * a copy of the Companion at a place that stays, since the Companion itself moves with the desktop
 * app or its download. A copy also leaves the Companion free to update while an agent runs it.
 */

/** Whether this is the Companion compiled into one program (`build.ts`), which can be copied. */
export const COMPILED = process.env.ATORIE_COMPANION_COMPILED === '1'

export type AgentCommandOptions = {
  dataRoot: string
  /** The program to copy; null where there is none, as when run from the repository. */
  program?: string | null
  platform?: NodeJS.Platform
  log: (line: string) => void
}

/** What tells one build of the program from another without reading it. */
async function markOf(program: string): Promise<string> {
  const { size, mtimeMs } = await stat(program)
  return `${size} ${Math.round(mtimeMs)}`
}

/**
 * Copies the program to its place when the one there is of another build, and gives the place, or
 * null when nothing is there. A copy that is running is set aside, not overwritten.
 */
export async function installAgentCommand(options: AgentCommandOptions): Promise<string | null> {
  const { dataRoot, log, program = COMPILED ? process.execPath : null } = options
  if (!program) return null
  const windows = (options.platform ?? process.platform) === 'win32'
  const folder = join(dataRoot, 'bin')
  const name = windows ? 'atorie.exe' : 'atorie'
  const place = join(folder, name)
  const markFile = join(folder, 'atorie.build')
  try {
    await mkdir(folder, { recursive: true })
    // Copies set aside earlier, whose agents have ended since; one still running stays.
    for (const file of await readdir(folder))
      if (file.startsWith(`${name}.old-`))
        await rm(join(folder, file), { force: true }).catch(() => undefined)
    const mark = await markOf(program)
    const there = await stat(place).catch(() => null)
    const kept = await readFile(markFile, 'utf8').catch(() => null)
    if (there && kept === mark) return place
    const fresh = `${place}.new-${process.pid}`
    try {
      await copyFile(program, fresh, constants.COPYFILE_FICLONE)
      if (!windows) await chmod(fresh, 0o755)
      // Windows renames a running program but does not let another take its name.
      if (windows && there) await rename(place, `${place}.old-${Date.now()}`)
      await rename(fresh, place)
    } finally {
      await rm(fresh, { force: true })
    }
    await writeFile(markFile, mark)
    return place
  } catch (error) {
    log(`[threads] could not put atorie mcp in place: ${errorMessage(error)}`)
    // An older copy still works.
    return (await stat(place).catch(() => null)) ? place : null
  }
}
