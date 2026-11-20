import { claudeStatus } from '#threads/clis/claude'
import { RPC_ERROR, RPCError } from '#threads/protocol/errors'
import {
  helloParamsSchema,
  PROTOCOL_VERSION,
  type CLIStatus,
  type HelloResult
} from '#threads/protocol/schema'
import type { MethodHandler } from '#threads/server/socket'
import * as v from 'valibot'

/** The Companion's own version, which `companion.hello` reports. */
export const COMPANION_VERSION = '0.0.0'

/** How many threads may run at once on this machine until settings say otherwise (C-07). */
export const DEFAULT_MAX_PARALLEL = 3

export interface CompanionOptions {
  /** How the CLIs on this machine are found; tests replace it. */
  detectCLIs?: () => Promise<{ claude: CLIStatus; codex: CLIStatus }>
}

function parse<T extends v.GenericSchema>(schema: T, params: unknown): v.InferOutput<T> {
  const parsed = v.safeParse(schema, params)
  if (!parsed.success)
    throw new RPCError(RPC_ERROR.invalidInput, 'Invalid params', v.flatten(parsed.issues).nested)
  return parsed.output
}

/** The JSON-RPC methods the app may call (03 §2.4). Phase 0 answers only `companion.hello`. */
export function companionMethods(options: CompanionOptions = {}): Map<string, MethodHandler> {
  // Codex is out of scope for now (03 §3.3): it is always reported missing.
  const detectCLIs =
    options.detectCLIs ??
    (async () => ({ claude: await claudeStatus(), codex: { found: false, loggedIn: false } }))
  return new Map<string, MethodHandler>([
    [
      'companion.hello',
      async (params): Promise<HelloResult> => {
        const hello = parse(helloParamsSchema, params)
        if (hello.protocol !== PROTOCOL_VERSION) {
          throw new RPCError(
            RPC_ERROR.protocolMismatch,
            'The app and the Companion speak different protocol versions',
            {
              app: hello.protocol,
              companion: PROTOCOL_VERSION
            }
          )
        }
        return {
          protocol: PROTOCOL_VERSION,
          companionVersion: COMPANION_VERSION,
          clis: await detectCLIs(),
          limits: { maxParallel: DEFAULT_MAX_PARALLEL }
        }
      }
    ]
  ])
}
