import { fail, numberOf } from './session'

/*
 * Reading a command line as the prototype's `lg batch` reads it: `#` starts a comment, words split
 * as a POSIX shell splits them, and arguments are matched to each command's positionals and
 * `--flags` as argparse matches them.
 */

/** A line's words, quotes and backslashes taken as `shlex.split` takes them. */
export function splitWords(line: string): string[] {
  const words: string[] = []
  let word = ''
  let inWord = false
  let quote: '"' | "'" | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      else word += ch
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) word += line[++i]
      else word += ch
      continue
    }
    if (/\s/.test(ch)) {
      if (inWord) words.push(word)
      word = ''
      inWord = false
      continue
    }
    inWord = true
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '\\' && i + 1 < line.length) word += line[++i]
    else word += ch
  }
  if (quote) fail('No closing quotation')
  if (inWord) words.push(word)
  return words
}

type ValueType = 'string' | 'number' | 'integer'

export interface PositionalSpec {
  name: string
  /** `one` is required, `optional` is argparse's `?`, `some` is `+`, `any` is `*`. */
  count: 'one' | 'optional' | 'some' | 'any'
  type?: ValueType
}

export interface FlagSpec {
  /** How many values follow the flag; 0 makes it a switch. */
  arity: 0 | 1 | 2
  type?: ValueType
  choices?: readonly string[]
}

export interface CommandSpec {
  usage: string
  positionals: readonly PositionalSpec[]
  flags?: Readonly<Record<string, FlagSpec>>
}

export type ArgValue = string | number | boolean | string[] | undefined
export type Args = Record<string, ArgValue>

function typed(command: string, name: string, text: string, type: ValueType = 'string') {
  if (type === 'string') return text
  const n = numberOf(text)
  if (n === null || (type === 'integer' && !Number.isInteger(n)))
    fail(
      `${command}: ${name} wants ${type === 'integer' ? 'a whole number' : 'a number'}, got '${text}'`
    )
  return n
}

/** A `--flag`'s values, taking as many following words as it wants; returns the next index. */
function readFlag(
  command: string,
  spec: CommandSpec,
  words: readonly string[],
  i: number,
  args: Args
) {
  const eq = words[i].indexOf('=')
  const name = eq === -1 ? words[i].slice(2) : words[i].slice(2, eq)
  const inline = eq === -1 ? undefined : words[i].slice(eq + 1)
  const flag = spec.flags?.[name]
  if (!flag) fail(`${command}: unknown option --${name}; usage: ${spec.usage}`)
  const key = name.replaceAll('-', '_')
  if (flag.arity === 0) {
    if (inline !== undefined) fail(`${command}: --${name} takes no value`)
    args[key] = true
    return i
  }
  const values = inline === undefined ? [] : [inline]
  let at = i
  while (values.length < flag.arity) {
    const next = words.at(at + 1)
    if (next === undefined || (next.startsWith('--') && numberOf(next) === null))
      fail(`${command}: --${name} wants ${flag.arity === 1 ? 'a value' : `${flag.arity} values`}`)
    values.push(next)
    at++
  }
  if (flag.choices && !flag.choices.includes(values[0]))
    fail(`${command}: --${name} must be one of ${flag.choices.join(', ')}`)
  args[key] = flag.arity === 1 ? typed(command, `--${name}`, values[0], flag.type) : values
  return at
}

/** Positional words matched to the spec as argparse matches them, optional ones only if spare. */
function assignPositionals(
  command: string,
  spec: CommandSpec,
  positional: readonly string[],
  args: Args
) {
  const required = (from: number) =>
    spec.positionals.slice(from).filter((p) => p.count === 'one' || p.count === 'some').length
  let at = 0
  for (const [index, p] of spec.positionals.entries()) {
    const left = positional.length - at
    const after = required(index + 1)
    if (p.count === 'one') {
      if (left < 1) fail(`usage: ${spec.usage}`)
      args[p.name] = typed(command, p.name, positional[at++], p.type)
    } else if (p.count === 'optional') {
      if (left > after) args[p.name] = typed(command, p.name, positional[at++], p.type)
    } else {
      const taken = positional.slice(at, positional.length - after)
      if (p.count === 'some' && taken.length === 0) fail(`usage: ${spec.usage}`)
      args[p.name] = taken
      at += taken.length
    }
  }
  if (at < positional.length)
    fail(
      `${command}: unrecognized arguments: ${positional.slice(at).join(' ')}; usage: ${spec.usage}`
    )
}

/** A command's words matched to its spec. Flags are always `--long`; `-3` is a number. */
export function parseArgs(command: string, spec: CommandSpec, words: readonly string[]): Args {
  const args: Args = {}
  const positional: string[] = []
  for (let i = 0; i < words.length; i++) {
    if (words[i].startsWith('--') && words[i] !== '--') i = readFlag(command, spec, words, i, args)
    else positional.push(words[i])
  }
  assignPositionals(command, spec, positional, args)
  return args
}

export const str = (args: Args, key: string): string | undefined => {
  const value = args[key]
  return typeof value === 'string' ? value : undefined
}

export const num = (args: Args, key: string): number | undefined => {
  const value = args[key]
  return typeof value === 'number' ? value : undefined
}

export const list = (args: Args, key: string): string[] => {
  const value = args[key]
  return Array.isArray(value) ? value : []
}
