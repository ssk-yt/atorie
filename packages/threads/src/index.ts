export { COMPANION_VERSION, createCompanion, type CompanionOptions } from './companion'
export { DEFAULT_MAX_PARALLEL, createScheduler, type Scheduler } from './threads/scheduler'
export { claudeRunner } from './runners/claude'
export { scriptedRunner, type Script, type ScriptStep } from './runners/scripted'
export type {
  Runner,
  RunEvents,
  RunHandle,
  RunnerSession,
  RunResult,
  SessionOptions,
  TurnInput,
  SessionEntry,
  SessionTranscript
} from './runners/types'
export {
  createThreadService,
  type ThreadService,
  type ThreadServiceOptions
} from './threads/service'
export { claudeStatus } from './clis/claude'
export {
  MAX_FRAME_BYTES,
  startCompanionServer,
  type CompanionServer,
  type CompanionServerOptions,
  type Connection,
  type MethodHandler
} from './server/socket'
