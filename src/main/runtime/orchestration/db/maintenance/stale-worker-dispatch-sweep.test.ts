import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import {
  DEFAULT_STALE_WORKER_DISPATCH_AGE_MS,
  sweepStaleWorkerDispatches
} from './stale-worker-dispatch-sweep'

const NOW = Date.parse('2026-01-01T00:20:00.000Z')
const AGED = '2026-01-01T00:00:00.000Z'

describe('stale worker Dispatch sweep', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  function startWorker(runtimeEpoch: string) {
    const task = db!.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const started = db!.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      runtimeEpoch
    })
    return { task, dispatchId: started.dispatch.id }
  }

  function ageWorker(dispatchId: string, at: string): void {
    db!.db
      .prepare('UPDATE worker_dispatches SET updated_at = ? WHERE dispatch_id = ?')
      .run(at, dispatchId)
  }

  it('settles a start another runtime left unknown once it is old enough', () => {
    db = new OrchestrationDb(':memory:')
    const { task, dispatchId } = startWorker('runtime_old')
    db.markWorkerStartUnknown(dispatchId, 'agent_readiness', 'connection lost')
    ageWorker(dispatchId, AGED)

    const swept = sweepStaleWorkerDispatches(db, {
      currentRuntimeEpoch: 'runtime_new',
      staleAfterMs: DEFAULT_STALE_WORKER_DISPATCH_AGE_MS,
      now: NOW
    })

    expect(swept).toEqual([
      { dispatchId, taskId: task.id, from: 'start_unknown', settled: 'failed' }
    ])
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('failed')
    expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
    expect(db.getTask(task.id)?.status).toBe('failed')
  })

  it('abandons a stop another runtime never settled and fails its Task', () => {
    db = new OrchestrationDb(':memory:')
    const { task, dispatchId } = startWorker('runtime_old')
    db.markWorkerStartUnknown(dispatchId, 'agent_readiness', 'connection lost')
    db.beginWorkerStop(dispatchId, 'runtime_old')
    db.markWorkerStopUnknown(dispatchId, 'The close was not proven.')
    ageWorker(dispatchId, AGED)

    const swept = sweepStaleWorkerDispatches(db, {
      currentRuntimeEpoch: 'runtime_new',
      staleAfterMs: DEFAULT_STALE_WORKER_DISPATCH_AGE_MS,
      now: NOW
    })

    expect(swept).toEqual([
      { dispatchId, taskId: task.id, from: 'stop_unknown', settled: 'abandoned' }
    ])
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('abandoned')
    expect(db.getDispatchContextById(dispatchId)?.status).toBe('failed')
    expect(db.getTask(task.id)?.status).toBe('failed')
  })

  it('never sweeps this runtime or a start that is not old enough', () => {
    db = new OrchestrationDb(':memory:')
    const current = startWorker('runtime_new')
    const fresh = startWorker('runtime_old')
    db.markWorkerStartUnknown(current.dispatchId, 'agent_readiness', 'connection lost')
    db.markWorkerStartUnknown(fresh.dispatchId, 'agent_readiness', 'connection lost')
    ageWorker(current.dispatchId, AGED)

    expect(
      sweepStaleWorkerDispatches(db, {
        currentRuntimeEpoch: 'runtime_new',
        staleAfterMs: DEFAULT_STALE_WORKER_DISPATCH_AGE_MS,
        now: NOW
      })
    ).toEqual([])
    expect(db.getWorkerDispatch(current.dispatchId)?.state).toBe('start_unknown')
    expect(db.getWorkerDispatch(fresh.dispatchId)?.state).toBe('start_unknown')
  })
})
