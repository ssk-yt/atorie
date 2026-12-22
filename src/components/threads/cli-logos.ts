import type { CLIName } from '@open-pencil/threads/protocol'

/** Each coding agent's logo, by the name `ProviderLogo` knows it by. */
export const CLI_LOGOS: Record<CLIName, string> = {
  claude: 'acp:claude-code',
  codex: 'acp:codex',
  agy: 'acp:antigravity'
}
