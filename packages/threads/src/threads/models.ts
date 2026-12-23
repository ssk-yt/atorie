import type { CLIName, ModelOption } from '#threads/protocol/schema'

import { MINUTE_MS } from '@open-pencil/std/timing'

import { runnerFor, type ThreadServiceOptions } from './options'

/** Claude's model families, strongest first: a missing model falls to its own, then weaker ones. */
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku']

function familyOf(id: string): number {
  const index = FAMILIES.findIndex((family) => id.includes(family))
  return index === -1 ? FAMILIES.length : index
}

/** The offered model a requested ID or alias names, if any. */
export function findModel(requested: string, offered: readonly ModelOption[]) {
  return offered.find((model) => model.id === requested || model.aliases.includes(requested))
}

/**
 * The model a run uses (03 §2.4, when a model is not available): the requested one if this
 * machine's CLI offers it, else the nearest it does: the same family's newest, then the next
 * family down, then the first offered. With nothing offered (the list could not be read), the
 * requested one, for the CLI to judge.
 */
export function pickModel(
  requested: string | undefined,
  offered: readonly ModelOption[]
): { model: ModelOption | null; fallback: boolean } {
  if (offered.length === 0) return { model: null, fallback: false }
  // None asked for, as when only the CLI was chosen: its default, which it lists first.
  if (!requested) return { model: offered[0], fallback: false }
  const exact = findModel(requested, offered)
  if (exact) return { model: exact, fallback: false }
  const family = familyOf(requested)
  const nearest =
    offered.find((model) => familyOf(model.id) === family) ??
    offered.find((model) => familyOf(model.id) > family) ??
    offered[0]
  return { model: nearest ?? null, fallback: true }
}

/** The effort a run uses: the requested one if the model takes it, else the model's default. */
export function pickEffort(requested: string | undefined, model: ModelOption | null) {
  if (!model || requested === undefined || model.efforts.includes(requested)) return requested
  return model.defaultEffort ?? model.efforts.at(0)
}

/** How long a CLI's list of models is good for without asking: what a login may use changes too. */
const MODELS_FRESH_MS = 10 * MINUTE_MS

/**
 * The models a CLI offers, asked once (again after a failure), and the model and effort a run
 * uses: the requested ones, or the nearest this machine has.
 */
export function createModelPicker(options: {
  models(): Promise<ModelOption[]>
  /** The CLI's version now. */
  version?(): Promise<string | null>
  /** The CLI was updated since its models were asked: what runs of it is of the old one. */
  updated?(): void
}) {
  let offered: Promise<ModelOption[]> | null = null
  let asked = { version: null as string | null, at: 0 }

  async function ask(before: ModelOption[]): Promise<ModelOption[]> {
    try {
      const [version, models] = await Promise.all([options.version?.() ?? null, options.models()])
      asked = { version, at: Date.now() }
      return models
    } catch {
      offered = null
      return before
    }
  }
  const list = () => (offered ??= ask([]))

  /**
   * The list as the person opens the menu: an updated CLI's new models are there at once,
   * without waiting for an update of Atorie.
   */
  async function refresh(): Promise<ModelOption[]> {
    if (!offered) return list()
    const known = await offered
    const version = (await options.version?.()) ?? null
    const updated = version !== asked.version
    if (!updated && Date.now() - asked.at < MODELS_FRESH_MS) return known
    if (updated) options.updated?.()
    return (offered = ask(known))
  }

  async function pick(requested: string | undefined, effort: string | undefined) {
    const { model, fallback } = pickModel(requested, await list())
    return {
      model: model?.id ?? requested ?? '',
      effort: pickEffort(effort, model),
      fallbackFrom: fallback && requested ? requested : null
    }
  }
  return { list, refresh, pick }
}

/** Every CLI's models, each asked of its own (03 §2.4 `models.list`). */
export function createModels(
  options: Pick<ThreadServiceOptions, 'runner' | 'runners' | 'cliVersion' | 'wslCLI'>,
  updated: (cli: CLIName) => void
) {
  const pickers = new Map<CLIName, ReturnType<typeof createModelPicker>>()
  function of(cli: CLIName) {
    const known = pickers.get(cli)
    if (known) return known
    const runner = runnerFor(options, cli)
    const picker = createModelPicker({
      models: async () => runner.models(await options.wslCLI?.(cli)),
      version: () => options.cliVersion?.(cli) ?? Promise.resolve(null),
      updated: () => updated(cli)
    })
    pickers.set(cli, picker)
    return picker
  }
  return {
    /** The CLI is another one now, whose models are asked of it. */
    forget(cli: CLIName) {
      pickers.delete(cli)
      updated(cli)
    },
    list: (cli: CLIName, fresh = false) => (fresh ? of(cli).refresh() : of(cli).list()),
    pick: (cli: CLIName, requested: string | undefined, effort: string | undefined) =>
      of(cli).pick(requested, effort)
  }
}
