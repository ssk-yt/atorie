#!/usr/bin/env bun
import { companionMethods } from '#threads/companion'
import { startCompanionServer } from '#threads/server/socket'

import { randomHex } from '@open-pencil/std/random'

/** Printed once on stdout when the Companion listens; the app reads the port and token from it. */
export const READY_PREFIX = 'openfigma-threads-ready'

const requestedPort = Number(process.env.OPENFIGMA_THREADS_PORT ?? 0)
const token = process.env.OPENFIGMA_THREADS_TOKEN || randomHex(32)
const server = startCompanionServer({
  token,
  port: Number.isInteger(requestedPort) && requestedPort > 0 ? requestedPort : 0,
  methods: companionMethods(),
  onConnect: (connection) => process.stderr.write(`[threads] app connected (#${connection.id})\n`),
  onDisconnect: (connection) =>
    process.stderr.write(`[threads] app disconnected (#${connection.id})\n`)
})

process.stdout.write(`${JSON.stringify({ ready: READY_PREFIX, port: server.port, token })}\n`)
process.stderr.write(`[threads] listening on ws://127.0.0.1:${server.port}\n`)

const shutdown = async () => {
  await server.stop()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
