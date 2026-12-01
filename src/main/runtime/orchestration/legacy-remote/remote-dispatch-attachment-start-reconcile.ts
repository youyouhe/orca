import type { OrchestrationDb } from '../db/orchestration-db'
import { toSqliteUtcTimestamp } from '../db/utc-timestamp'
import { resolveFederationAttachTimeoutMs } from '../../../../shared/orchestration/orchestration-timing-budgets'

/**
 * An attachment left `starting` past the home's attach deadline has no driver left to finish it: the
 * runtime that owned the attach died mid-setup. `start_unknown` hands it to the retry paths (stop,
 * worker report) while its stage and effects stay as recorded, since its setup may have applied some.
 */
export function reconcileStaleStartingAttachments(
  db: OrchestrationDb,
  options: { budgetMs?: number; nowMs?: number } = {}
): number {
  const cutoff = toSqliteUtcTimestamp(
    (options.nowMs ?? Date.now()) - (options.budgetMs ?? resolveFederationAttachTimeoutMs())
  )
  // updated_at, not created_at: a stage the attach still records is proof its driver is alive.
  const result = db.db
    .prepare(
      `UPDATE remote_dispatch_attachments
       SET state = 'start_unknown', updated_at = datetime('now')
       WHERE state = 'starting' AND updated_at <= ?`
    )
    .run(cutoff)
  return Number(result.changes)
}
