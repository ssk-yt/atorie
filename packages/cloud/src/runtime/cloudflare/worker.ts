import { AsyncLocalStorage } from 'node:async_hooks'

import { defaultRelayURL, RELAY_PATH } from '#cloud/contract'
import { createPostgresCloudDatabase } from '#cloud/runtime/postgres/database'
import {
  createPostgresPool,
  createScopedPostgresCloudDatabase
} from '#cloud/runtime/postgres/scoped'
import { createS3ObjectStore } from '#cloud/runtime/s3/objects'
import { createCloudServer } from '#cloud/runtime/site/server'
import {
  cleanupPassOptions,
  cloudErrorHandler,
  cloudRequestId,
  createCleanupServices,
  createCloudApp,
  createCloudAuthenticationRuntime,
  createConfiguredCloudPolicy,
  createInvitationOutbox,
  createTransactionalEmailService,
  reportCloudError,
  runCleanup,
  type CloudErrorReporter,
  type CloudErrorSource,
  type TransactionalEmailService
} from '#cloud/server'
import { Hono } from 'hono'

import { createCloudflareEmailTransport } from './email'
import {
  cloudflareCloudSetup,
  type CloudflareCloudEnvironment,
  type PreparedCloudflareCloud
} from './environment'
import { cloudflareRayId } from './logging'
import { inMaintenance, maintenanceResponse } from './maintenance'
import { createCloudflareRelayObject, relayFor, relayRoute } from './relay'
import { assetSiteFiles } from './site'
import { provideXMLParser } from './xml'

function emailTransport({ config }: PreparedCloudflareCloud, env: CloudflareCloudEnvironment) {
  if (config.emailTransport !== 'cloudflare') return undefined
  if (!env.EMAIL) throw new Error('[email] transport = "cloudflare" needs the EMAIL binding')
  return createCloudflareEmailTransport(env.EMAIL)
}

/** A reporter whose reports keep the Worker running until they are sent. */
function keptAlive(
  reporter: CloudErrorReporter | undefined,
  context: Pick<ExecutionContext, 'waitUntil'>
): CloudErrorReporter | undefined {
  if (!reporter) return undefined
  return (error, errorContext) => {
    const reported = reporter(error, errorContext)
    context.waitUntil(reported)
    return reported
  }
}

/**
 * What one request or cron run needs. Workers can't share connections between requests, so each
 * gets its own database client, closed once its background work settles.
 */
function cloudServices(
  prepared: PreparedCloudflareCloud,
  env: CloudflareCloudEnvironment,
  context: Pick<ExecutionContext, 'waitUntil'>
) {
  const { config } = prepared
  const reporter = keptAlive(prepared.reportError, context)
  const reportError = (message: string, error: unknown, source: CloudErrorSource) =>
    reportCloudError(reporter, message, error, { source })
  // Hyperdrive keeps no session settings and ends queries past its own limit.
  const database = createPostgresCloudDatabase({
    connectionString: config.databaseURL,
    statementTimeoutMs: null
  })
  const objects = createS3ObjectStore(config)
  const transport = emailTransport(prepared, env)
  const queued = createTransactionalEmailService(database, {
    encryptionSecret: config.authSecret,
    from: config.emailFrom ?? '',
    replyTo: config.emailReplyTo,
    transport
  })
  // Mail is sent once the request is done rather than by a polling worker, so sign-in links
  // don't wait for the next cron run.
  let enqueued = false
  const email: TransactionalEmailService = {
    ...queued,
    enqueue(input, transaction) {
      enqueued = true
      return queued.enqueue(input, transaction)
    }
  }
  const background: Promise<unknown>[] = []
  const runInBackground = (task: Promise<unknown>) => {
    background.push(
      task.catch((error: unknown) => reportError('Background work failed', error, 'background'))
    )
  }
  const deliver = () =>
    email.deliverPending({
      batchSize: config.emailBatchSize,
      leaseDurationMs: config.emailLeaseDurationMs,
      maximumAttempts: config.emailMaximumAttempts
    })
  return {
    config,
    database,
    objects,
    email,
    transport,
    runInBackground,
    deliver,
    reporter,
    /** Sends what the request queued and closes the database after everything it started. */
    finish() {
      context.waitUntil(
        Promise.allSettled(background)
          .then(() => (enqueued && transport ? deliver() : undefined))
          .catch((error: unknown) => reportError('Sending email failed', error, 'email'))
          .then(() => database.destroy())
      )
    }
  }
}

/**
 * What one request holds while the app serves it (fork, docs/07 §9.1): its own database
 * connections, opened by its first query, and the work to finish after it answered.
 */
type RequestScope = {
  env: CloudflareCloudEnvironment
  context: Pick<ExecutionContext, 'waitUntil'>
  pool?: ReturnType<typeof createPostgresPool>
  background: Promise<unknown>[]
  /** Whether the request queued email, to send once it is done. */
  enqueued: boolean
}

/** The request being served, wherever the app's code runs for it. */
const requests = new AsyncLocalStorage<RequestScope>()

function currentRequest(): RequestScope {
  const scope = requests.getStore()
  if (!scope) throw new Error('The Cloud app ran outside a request')
  return scope
}

/**
 * The app, built once for the isolate rather than for every request (fork, docs/07 §9.1):
 * building it took most of a request's CPU time, past the free plan's 10 ms. Only what a request
 * cannot share is its own, in its `RequestScope`: Workers can't share connections between
 * requests, so each query runs on those of the request that asks, and a request that asks
 * nothing opens none.
 */
function createIsolateCloud(
  prepared: PreparedCloudflareCloud,
  env: CloudflareCloudEnvironment,
  relay: (env: CloudflareCloudEnvironment, documentId: string) => ReturnType<typeof relayFor>
) {
  const { config } = prepared
  const reporter: CloudErrorReporter = (error, errorContext) => {
    const reported = prepared.reportError(error, errorContext)
    requests.getStore()?.context.waitUntil(reported)
    return reported
  }
  const reportError = (message: string, error: unknown, source: CloudErrorSource) =>
    reportCloudError(reporter, message, error, { source })
  const database = createScopedPostgresCloudDatabase(
    () => (currentRequest().pool ??= createPostgresPool(config.databaseURL))
  )
  const objects = createS3ObjectStore(config)
  const transport = emailTransport(prepared, env)
  const queued = createTransactionalEmailService(database, {
    encryptionSecret: config.authSecret,
    from: config.emailFrom ?? '',
    replyTo: config.emailReplyTo,
    transport
  })
  // Mail is sent once the request is done rather than by a polling worker, so sign-in links
  // don't wait for the next cron run.
  const email: TransactionalEmailService = {
    ...queued,
    enqueue(input, transaction) {
      currentRequest().enqueued = true
      return queued.enqueue(input, transaction)
    }
  }
  const runInBackground = (task: Promise<unknown>) => {
    const settled = task.catch((error: unknown) =>
      reportError('Background work failed', error, 'background')
    )
    requests.getStore()?.background.push(settled)
  }
  const inRelay = (documentId: string) => relay(currentRequest().env, documentId)
  const { auth, enrollment } = createCloudAuthenticationRuntime(config, database, email, {
    runInBackground,
    validateSchema: false
  })
  const app = createCloudApp({
    config,
    database,
    auth,
    objects,
    invitationOutbox: transport ? createInvitationOutbox(email) : undefined,
    transactionalEmail: email,
    enrollment,
    servicesSigningKey: prepared.servicesSigningKey,
    relayURL: config.relayURL ?? defaultRelayURL(config.publicURL),
    onDocumentRestored: (documentId) => runInBackground(inRelay(documentId).startOver(documentId)),
    onDocumentTakenDown: (documentId) =>
      runInBackground(inRelay(documentId).closeDocument(documentId)),
    onThreadsNarrowed: (documentId) =>
      runInBackground(inRelay(documentId).closeThreadViewers(documentId)),
    onDocumentVersionsChanged: (documentId) =>
      runInBackground(inRelay(documentId).announceVersions(documentId)),
    onDocumentCommentsChanged: (documentId, threadId) =>
      runInBackground(inRelay(documentId).announceComments(documentId, threadId)),
    runInBackground,
    reportError: reporter,
    forwardedRequestId: cloudflareRayId
  })
  const server = createCloudServer(app, {
    site: assetSiteFiles(env.ASSETS),
    indexingPolicy: config.indexingPolicy,
    reportError: reporter
  })
  const deliver = () =>
    email.deliverPending({
      batchSize: config.emailBatchSize,
      leaseDurationMs: config.emailLeaseDurationMs,
      maximumAttempts: config.emailMaximumAttempts
    })

  return {
    prepared,
    /** Answers `request` with connections and background work of its own. */
    fetch(
      request: Request,
      requestEnv: CloudflareCloudEnvironment,
      context: Pick<ExecutionContext, 'waitUntil'>
    ): Promise<Response> {
      const scope: RequestScope = { env: requestEnv, context, background: [], enqueued: false }
      return requests.run(scope, async () => {
        try {
          return await server.fetch(request)
        } finally {
          // Sends what the request queued and closes its connections after all it started.
          context.waitUntil(
            Promise.allSettled(scope.background)
              .then(() => (scope.enqueued && transport ? deliver() : undefined))
              .catch((error: unknown) => reportError('Sending email failed', error, 'email'))
              .then(() => scope.pool?.end())
          )
        }
      })
    }
  }
}

/** Cleanup, and email that failed to send after its request or that a full batch left behind. */
async function runScheduled(
  prepared: PreparedCloudflareCloud,
  env: CloudflareCloudEnvironment,
  context: Pick<ExecutionContext, 'waitUntil'>
) {
  const services = cloudServices(prepared, env, context)
  const { config, database, objects } = services
  try {
    if (config.cleanupEnabled) {
      const policy = createConfiguredCloudPolicy(config, database)
      await runCleanup(
        createCleanupServices(
          config,
          database,
          objects,
          policy,
          services.reporter,
          services.transport ? services.email : undefined
        ),
        cleanupPassOptions(config)
      )
    }
    if (services.transport) await services.deliver()
  } finally {
    services.finish()
  }
}

/**
 * OpenPencil Cloud on Cloudflare Workers, configured by a deployment TOML. The Worker serves the
 * API, the editor, and the portal per request, a Durable Object per document runs its collaboration rooms, and a
 * Cron Trigger runs cleanup and retries email.
 */
export type CloudflareCloudOptions = {
  /**
   * Where collaboration rooms' Durable Objects run and keep their storage, such as `eu` for a
   * deployment whose data stays in the EU; by default, near whoever opens the room first.
   */
  relayJurisdiction?: DurableObjectJurisdiction
}

export function createCloudflareCloud(
  configSource: string,
  { relayJurisdiction }: CloudflareCloudOptions = {}
) {
  provideXMLParser()
  const { prepare, reporter } = cloudflareCloudSetup(configSource)
  const relay = (env: CloudflareCloudEnvironment, documentId: string) =>
    relayFor(env, documentId, relayJurisdiction)
  let isolate: ReturnType<typeof createIsolateCloud> | undefined

  const router = new Hono<{ Bindings: CloudflareCloudEnvironment }>()
    // Setup, relay routing, and the runtime around the app; the app reports its own errors.
    .onError((error, c) => cloudErrorHandler(keptAlive(reporter(), c.executionCtx))(error, c))
    .use('*', cloudRequestId(cloudflareRayId))
    .get(RELAY_PATH, relayRoute(relayJurisdiction))
    .all('*', async (c) => {
      const prepared = await prepare(c.env)
      // A config that failed to load is prepared again, and its app built again with it.
      if (isolate?.prepared !== prepared) isolate = createIsolateCloud(prepared, c.env, relay)
      return isolate.fetch(c.req.raw, c.env, c.executionCtx)
    })

  const worker: ExportedHandler<CloudflareCloudEnvironment> = {
    fetch: (request, env, context) =>
      inMaintenance(env) ? maintenanceResponse(request) : router.fetch(request, env, context),

    async scheduled(_controller, env, context) {
      if (inMaintenance(env)) return
      try {
        await runScheduled(await prepare(env), env, context)
      } catch (error) {
        await reportCloudError(reporter(), 'Scheduled run failed', error, { source: 'scheduled' })
        throw error
      }
    }
  }

  return { worker, CollaborationRelayObject: createCloudflareRelayObject(prepare) }
}
