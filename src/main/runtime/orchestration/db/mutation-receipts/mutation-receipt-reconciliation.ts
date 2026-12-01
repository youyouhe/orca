import type { OrchestrationDb } from '../orchestration-db'

/** How long an unowned pending receipt waits before reconciliation may close it. */
export const MUTATION_RECEIPT_RECONCILE_AFTER_MS = 5 * 60_000

const ACTIVE_DISPATCH_EVIDENCE_SQL = `
  SELECT 1 FROM worker_dispatches
    WHERE dispatch_id = ? AND state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')
  UNION ALL
  SELECT 1 FROM dispatch_contexts WHERE id = ? AND status IN ('pending', 'dispatched')
  UNION ALL
  SELECT 1 FROM remote_dispatches WHERE dispatch_id = ? AND status IN ('pending', 'dispatched')
  UNION ALL
  SELECT 1 FROM remote_placements WHERE dispatch_id = ? AND state = 'accepted'
  UNION ALL
  SELECT 1 FROM remote_dispatch_attachments
    WHERE dispatch_id = ? AND state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')
  LIMIT 1
`

function reconcileAfterMs(): number {
  const configured = Number(process.env.ORCA_MUTATION_RECEIPT_RECONCILE_AFTER_MS)
  return Number.isFinite(configured) && configured > 0
    ? configured
    : MUTATION_RECEIPT_RECONCILE_AFTER_MS
}

/** A checkpoint a replay resumes on purpose; its outcome is not unknown, so reconciliation leaves it. */
function isResumableCheckpoint(receipt: string | null): boolean {
  if (!receipt) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(receipt)
    return typeof parsed === 'object' && parsed !== null && 'pending' in parsed
  } catch {
    return false
  }
}

function acceptedDispatchId(receipt: string | null): string | undefined {
  if (!receipt) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(receipt)
    if (!parsed || typeof parsed !== 'object' || !('accepted' in parsed)) {
      return undefined
    }
    const accepted = parsed.accepted
    return accepted &&
      typeof accepted === 'object' &&
      'dispatchId' in accepted &&
      typeof accepted.dispatchId === 'string'
      ? accepted.dispatchId
      : undefined
  } catch {
    return undefined
  }
}

function safeParse(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

/**
 * Closes pending receipts a restart cut before any live Dispatch owned them. Evidence of an active
 * Dispatch keeps a running write pending; closing frees its request id and capacity without claiming
 * the operation happened, which `request-show` reports as abandoned.
 */
export function reconcileStalePendingMutationReceipts(
  this: OrchestrationDb,
  options: { olderThanMs?: number; now?: Date } = {}
): number {
  const olderThanMs = options.olderThanMs ?? reconcileAfterMs()
  const cutoff = `-${Math.max(1, Math.ceil(olderThanMs / 1000))} seconds`
  const now = options.now ?? new Date()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
  const stale = this.db
    .prepare(
      `SELECT caller_fingerprint, request_id, method, receipt FROM mutation_receipts
       WHERE state = 'pending' AND updated_at < datetime('now', ?)`
    )
    .all(cutoff) as {
    caller_fingerprint: string
    request_id: string
    method: string
    receipt: string | null
  }[]
  if (stale.length === 0) {
    return 0
  }
  const hasActiveDispatch = this.db.prepare(ACTIVE_DISPATCH_EVIDENCE_SQL)
  const close = this.db.prepare(
    `UPDATE mutation_receipts
     SET state = 'completed', receipt = ?, updated_at = datetime('now')
     WHERE caller_fingerprint = ? AND request_id = ? AND state = 'pending'
       AND updated_at < datetime('now', ?)`
  )
  const abandoned: {
    callerFingerprint: string
    requestId: string
    previous: unknown
  }[] = []
  for (const row of stale) {
    if (isResumableCheckpoint(row.receipt)) {
      continue
    }
    const dispatchId = acceptedDispatchId(row.receipt)
    if (
      dispatchId &&
      hasActiveDispatch.get(dispatchId, dispatchId, dispatchId, dispatchId, dispatchId)
    ) {
      continue
    }
    abandoned.push({
      callerFingerprint: row.caller_fingerprint,
      requestId: row.request_id,
      previous: row.receipt ? safeParse(row.receipt) : null
    })
  }
  if (abandoned.length === 0) {
    return 0
  }
  this.db.exec('BEGIN IMMEDIATE')
  let closed = 0
  try {
    for (const row of abandoned) {
      const receipt = JSON.stringify({
        abandoned: true,
        abandonedAt: now.toISOString(),
        reason:
          'No active Dispatch owned this pending mutation after the reconciliation window; its outcome is unknown.',
        pending: row.previous
      })
      const result = close.run(receipt, row.callerFingerprint, row.requestId, cutoff)
      closed += Number(result.changes)
    }
    this.db.exec('COMMIT')
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
  return closed
}
