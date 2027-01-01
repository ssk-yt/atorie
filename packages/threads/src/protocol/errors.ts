/** JSON-RPC error codes (03 §2.3). */
export const RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidInput: -32602,
  threadNotFound: -32001,
  badState: -32002,
  busy: -32003,
  cliMissing: -32004,
  hopLimit: -32005,
  locked: -32006,
  sessionLost: -32007,
  takeoverRefused: -32008,
  notRunner: -32009,
  notRevertable: -32010,
  protocolMismatch: -32011,
  noEditPermission: -32012,
  agentMissing: -32013,
  /** The app's copy of the threads is not in step with the room now: retry once it is. */
  outOfStep: -32014
} as const

/** An error a method handler throws to answer with a JSON-RPC error instead of a crash. */
export class RPCError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'RPCError'
  }
}

/**
 * A tab closed its connection before it answered a request: the request may not have been done,
 * and may be asked again of another tab with the document open.
 */
export class AppClosedError extends Error {
  constructor() {
    super('The app closed the connection')
    this.name = 'AppClosedError'
  }
}

/** A tab did not answer a request in time, as while its page is busy; it may still do it. */
export class AppSilentError extends Error {
  constructor(method: string) {
    super(`The app did not answer ${method}`)
    this.name = 'AppSilentError'
  }
}
