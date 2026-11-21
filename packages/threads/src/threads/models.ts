import type { ModelOption } from '#threads/protocol/schema'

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
  requested: string,
  offered: readonly ModelOption[]
): { model: ModelOption | null; fallback: boolean } {
  if (offered.length === 0) return { model: null, fallback: false }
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

/**
 * The models a runner offers, asked once (again after a failure), and the model and effort a run
 * uses: the requested ones, or the nearest this machine has.
 */
export function createModelPicker(listOffered: () => Promise<ModelOption[]>) {
  let offered: Promise<ModelOption[]> | null = null
  async function list(): Promise<ModelOption[]> {
    offered ??= listOffered().catch(() => {
      offered = null
      return []
    })
    return offered
  }
  async function pick(requested: string, effort: string | undefined) {
    const { model, fallback } = pickModel(requested, await list())
    return {
      model: model?.id ?? requested,
      effort: pickEffort(effort, model),
      fallbackFrom: fallback ? requested : null
    }
  }
  return { list, pick }
}
