import type { AgentDef, CLIName, RunSettings, ThreadRecord } from './schema'

type ThreadChoices = Pick<ThreadRecord, 'cli' | 'settings'>
type AgentChoices = Pick<AgentDef, 'runtime' | 'model' | 'effort' | 'mode'>

/** The CLI a thread runs on next, unless the message says another. */
export function threadCLI(thread: ThreadChoices | null, agent: AgentChoices): CLIName {
  if (!thread) return agent.runtime
  // A thread older than the choice of CLI has its model from the one it ran on.
  return thread.settings.cli ?? (thread.settings.model ? thread.cli : agent.runtime)
}

/**
 * A run's CLI, model, effort and mode: the message's, else the thread's, else its agent's. A
 * model and its effort count only for the CLI they are of; without one, the CLI's own default.
 */
export function runSettingsOf(
  chosen: RunSettings | undefined,
  thread: ThreadChoices | null,
  agent: AgentChoices
) {
  const own = threadCLI(thread, agent)
  const cli = chosen?.cli ?? own
  const kept = cli === own ? thread?.settings : undefined
  const usual = cli === agent.runtime ? agent : undefined
  return {
    cli,
    model: chosen?.model ?? kept?.model ?? usual?.model,
    effort: chosen?.effort ?? kept?.effort ?? usual?.effort,
    mode: chosen?.mode ?? thread?.settings.mode ?? agent.mode
  }
}
