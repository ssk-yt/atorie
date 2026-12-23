import { cliCommand, type Start } from './find'
import type { WSLCLI } from './wsl'

/** How to start a CLI with `args`: the one inside WSL, `executable`, or the one installed here. */
export function cliStart(
  name: string,
  args: string[],
  at: { executable?: string; wsl?: WSLCLI | null; cwd?: string }
): Start {
  if (at.wsl) return at.wsl.start(args, { cwd: at.cwd })
  return { command: [...cliCommand(name, at.executable), ...args], cwd: at.cwd }
}
