import type { OrchestrationDb } from '../orchestration-db'
import { toSqliteUtcTimestamp } from '../utc-timestamp'
import { getRemotePlacement, releaseRemotePlacement } from './remote-placements'

/** A reservation this old never got its start's answer, so no Dispatch there can still adopt it. */
export const STALE_REMOTE_RESERVATION_MS = 10 * 60_000

/** Operators with servers whose start answers legitimately outlive the default can raise it. */
export function staleRemoteReservationMs(): number {
  const configured = Number(process.env.ORCA_REMOTE_RESERVATION_TTL_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : STALE_REMOTE_RESERVATION_MS
}

/**
 * Frees every Task whose reservation outlived any answer, with no Dispatch to speak for it: the
 * start that made it died before the server could. A Task that start created ends failed, as a
 * local start that fails after creating its Task leaves it; any other goes back to its prior status.
 * A closed link's rows are left to its close, which already fails the Tasks it held.
 */
export function releaseStaleReservedPlacements(
  db: OrchestrationDb,
  options: { olderThanMs?: number; nowMs?: number } = {}
): number {
  const cutoff = toSqliteUtcTimestamp(
    (options.nowMs ?? Date.now()) - (options.olderThanMs ?? staleRemoteReservationMs())
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this projection selects exactly these three columns.
  const stale = db.db
    .prepare(
      `SELECT task_id, request_key, created_by_start FROM remote_placements
       WHERE state = 'reserved' AND dispatch_id IS NULL AND created_at <= ?
         AND conversation_id IN (SELECT conversation_id FROM remote_run_links WHERE state = 'open')`
    )
    .all(cutoff) as { task_id: string; request_key: string; created_by_start: number }[]
  let released = 0
  for (const placement of stale) {
    try {
      releaseRemotePlacement(db, placement.task_id, placement.request_key, {
        createdByStart: placement.created_by_start === 1
      })
      released += Number(getRemotePlacement(db, placement.task_id) === undefined)
    } catch (error) {
      // One Task that cannot transition must not hold the others; the next scan retries it.
      console.warn(
        `[orchestration] stale reservation for ${placement.task_id} was not released`,
        error
      )
    }
  }
  return released
}
