import type { OrchestrationDb } from '../orchestration-db'
import type { WorkerDispatchRow } from '../orchestration-records'
import { exposeUtcTimestamp } from '../utc-timestamp'
import { settleTaskAfterLostWorker } from '../dispatch-context/task-dispatch-reconciliation'
import { readStringColumn } from '../sqlite-row-value'
import { observeWorker } from '../../workers/turn-stops/worker-presence-report'

/** Long enough for a start or stop this runtime still owns, short enough to end a sink left by another runtime. */
export const DEFAULT_STALE_WORKER_DISPATCH_AGE_MS = 10 * 60_000

export type StaleWorkerDispatchState = 'start_unknown' | 'stopping' | 'stop_unknown'

function isStaleWorkerDispatchState(value: string | undefined): value is StaleWorkerDispatchState {
  return value === 'start_unknown' || value === 'stopping' || value === 'stop_unknown'
}

export type StaleWorkerSweepOutcome = {
  dispatchId: string
  taskId: string
  from: StaleWorkerDispatchState
  settled: 'failed' | 'abandoned'
}

export type StaleWorkerDispatchSweepOptions = {
  /** The epoch this runtime writes to the workers it owns; a different epoch is stale. */
  currentRuntimeEpoch: string
  staleAfterMs?: number
  now?: number
  notify?: (handle: string, messageType: string) => void
}

type StaleRow = {
  dispatch_id: string
  state: StaleWorkerDispatchState
  runtime_epoch: string | null
  updated_at: string
}

function readStaleRow(row: unknown): StaleRow[] {
  const dispatchId = readStringColumn(row, 'dispatch_id')
  const state = readStringColumn(row, 'state')
  const updatedAt = readStringColumn(row, 'updated_at')
  if (!dispatchId || !updatedAt || !isStaleWorkerDispatchState(state)) {
    return []
  }
  return [
    {
      dispatch_id: dispatchId,
      state,
      runtime_epoch: readStringColumn(row, 'runtime_epoch') ?? null,
      updated_at: updatedAt
    }
  ]
}

/**
 * Settles a Dispatch a previous runtime left undecided once it has been stale for long enough: its stop
 * never reported, or its start was never seen to run. Both the epoch and the age must disagree, so a
 * worker genuinely starting or stopping in this runtime is never swept.
 */
export function sweepStaleWorkerDispatches(
  db: OrchestrationDb,
  options: StaleWorkerDispatchSweepOptions
): StaleWorkerSweepOutcome[] {
  const now = options.now ?? Date.now()
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_WORKER_DISPATCH_AGE_MS
  const rows = db.db
    .prepare(
      `SELECT wd.dispatch_id, wd.state, wd.runtime_epoch, wd.updated_at
         FROM worker_dispatches wd
        WHERE wd.state IN ('start_unknown', 'stopping', 'stop_unknown')
          AND wd.runtime_epoch IS NOT NULL
          AND wd.runtime_epoch <> ?
          AND NOT EXISTS (SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = wd.dispatch_id)
          AND NOT EXISTS (
            SELECT 1 FROM remote_dispatch_attachments attachment
             WHERE attachment.dispatch_id = wd.dispatch_id
          )
        ORDER BY wd.updated_at`
    )
    .all(options.currentRuntimeEpoch)
    .flatMap(readStaleRow)

  const swept: StaleWorkerSweepOutcome[] = []
  for (const row of rows) {
    const updatedAt = Date.parse(exposeUtcTimestamp(row.updated_at) ?? '')
    if (!Number.isFinite(updatedAt) || now - updatedAt < staleAfterMs) {
      continue
    }
    try {
      const settled = settleStaleDispatch(db, row, options)
      if (settled) {
        swept.push(settled)
      }
    } catch (error) {
      // One row that cannot settle must not hold back the others; the next pass retries it.
      console.warn(
        '[orchestration] settling a stale worker Dispatch failed',
        row.dispatch_id,
        error
      )
    }
  }
  return swept
}

function settleStaleDispatch(
  db: OrchestrationDb,
  row: StaleRow,
  options: StaleWorkerDispatchSweepOptions
): StaleWorkerSweepOutcome | undefined {
  const dispatch = db.getDispatchContextById(row.dispatch_id)
  const worker = db.getWorkerDispatch(row.dispatch_id)
  if (!dispatch || !worker || worker.state !== row.state) {
    return undefined
  }
  const cause =
    row.state === 'start_unknown'
      ? 'Orca restarted before this start reached a terminal receipt.'
      : 'Orca restarted before this stop reported its outcome.'
  let settled: StaleWorkerSweepOutcome['settled']
  if (row.state === 'start_unknown') {
    // A start never seen to run cannot continue: fail it as the restart pass would a failed start.
    db.failWorkerStart(row.dispatch_id, worker.stage, cause, 'start_unknown')
    settled = 'failed'
  } else {
    db.abandonWorkerDispatch(
      row.dispatch_id,
      options.currentRuntimeEpoch,
      'orca: stale worker stop sweep'
    )
    settled = 'abandoned'
    // The stop left the Task blocked with no worker to continue it; one failed Task lets its dependents say why.
    settleTaskAfterLostWorker(db, dispatch.task_id, 'failed')
  }
  reportSweptWorkerGone(db, row, worker, cause, options.notify)
  return { dispatchId: row.dispatch_id, taskId: dispatch.task_id, from: row.state, settled }
}

/** A sweep is news: the coordinator is told once, under a fence naming the epoch it came from. */
function reportSweptWorkerGone(
  db: OrchestrationDb,
  row: StaleRow,
  worker: WorkerDispatchRow,
  cause: string,
  notify: ((handle: string, messageType: string) => void) | undefined
): void {
  const dispatch = db.getDispatchContextById(row.dispatch_id)
  if (!dispatch || !notify) {
    return
  }
  observeWorker(
    db,
    { kind: 'local', dispatch },
    {
      presence: 'gone',
      fence: `stale-epoch:${worker.runtime_epoch ?? ''}:${row.updated_at}`,
      legacyStopKey: 'gone',
      gone: {
        from:
          dispatch.assignee_handle ?? worker.agent_terminal_handle ?? `dispatch:${row.dispatch_id}`,
        reason: 'lost',
        cause,
        lastOutput: undefined
      }
    },
    { getDb: () => db, isWaitingForMail: () => false, notify }
  )
}
