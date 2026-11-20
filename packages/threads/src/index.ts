export {
  COMPANION_VERSION,
  DEFAULT_MAX_PARALLEL,
  companionMethods,
  type CompanionOptions
} from './companion'
export { claudeStatus } from './clis/claude'
export {
  MAX_FRAME_BYTES,
  startCompanionServer,
  type CompanionServer,
  type CompanionServerOptions,
  type Connection,
  type MethodHandler
} from './server/socket'
