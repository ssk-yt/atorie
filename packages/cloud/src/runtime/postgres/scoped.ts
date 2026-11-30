import { createCloudDatabase } from '#cloud/server'
import { PostgresDialect } from 'kysely'
import { Pool } from 'pg'

/*
 * A database for a runtime that cannot keep a connection between requests but builds its app once
 * (fork, docs/07 §9.1): the app holds this one database for as long as it lives, and each query
 * runs on the connections of whoever is asking, which `pool` names when the query starts. A
 * request that asks nothing opens none.
 */

/** The connections one request opens, closed with `end` once its work is done. */
export function createPostgresPool(connectionString: string): Pool {
  return new Pool({ connectionString })
}

/** A database whose every query runs on a connection of the pool `pool` gives at that moment. */
export function createScopedPostgresCloudDatabase(pool: () => Pool) {
  return createCloudDatabase({
    dialect: new PostgresDialect({
      pool: {
        connect: () => pool().connect(),
        // The pools are their requests' to close; the database itself holds nothing.
        end: () => Promise.resolve(),
        // What Kysely reads to cancel a query, which it does on another connection of the pool.
        get options() {
          return pool().options
        }
      }
    })
  })
}
