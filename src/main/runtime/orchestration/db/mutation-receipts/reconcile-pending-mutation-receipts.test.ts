import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { isAbandonedMutationReceipt } from '../../../../../shared/orchestration/orchestration-mutation-request'

const METHOD = 'orchestration.taskUpdate'
const TASK = 'task_0123456789ab'
const OLD = '-10 minutes'

describe('reconciling pending mutation receipts a restart left unowned', () => {
  let db: OrchestrationDb

  afterEach(() => {
    db.close()
  })

  function beginPending(requestId: string, receipt?: string): void {
    const callerFingerprint = db.getOrCreateLocalMutationCallerFingerprint()
    db.beginMutationReceipt({ callerFingerprint, requestId, method: METHOD, payloadHash: 'hash' })
    if (receipt !== undefined) {
      db.db
        .prepare(`UPDATE mutation_receipts SET receipt = ? WHERE request_id = ?`)
        .run(receipt, requestId)
    }
    age(requestId)
  }

  function age(requestId: string): void {
    db.db
      .prepare(`UPDATE mutation_receipts SET updated_at = datetime('now', ?) WHERE request_id = ?`)
      .run(OLD, requestId)
  }

  function activeLocalDispatch(): string {
    const run = db.createRun({
      objective: 'work',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    db.createTask({ id: TASK, spec: 'work', runId: run.id })
    return createRootDispatch(db, TASK, 'term_worker').id
  }

  function activeRemoteDispatch(dispatchId: string): void {
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, status
         ) VALUES (?, 'conv_test', 'run_test', 'env_test', ?, 'dispatched')`
      )
      .run(dispatchId, TASK)
  }

  it('closes an old pending receipt with no owning Dispatch as abandoned', () => {
    db = new OrchestrationDb(':memory:')
    beginPending('request_old')

    expect(db.reconcileStalePendingMutationReceipts()).toBe(1)

    const row = db.getMutationReceipt(db.getOrCreateLocalMutationCallerFingerprint(), 'request_old')
    expect(row?.state).toBe('completed')
    const receipt = JSON.parse(row?.receipt ?? 'null')
    expect(isAbandonedMutationReceipt(receipt)).toBe(true)
    expect(receipt).toMatchObject({ abandoned: true })
  })

  it('keeps a pending receipt whose accepted Dispatch is still running here', () => {
    db = new OrchestrationDb(':memory:')
    const dispatchId = activeLocalDispatch()
    beginPending('request_started', JSON.stringify({ accepted: { taskId: TASK, dispatchId } }))

    expect(db.reconcileStalePendingMutationReceipts()).toBe(0)
    expect(
      db.getMutationReceipt(db.getOrCreateLocalMutationCallerFingerprint(), 'request_started')
        ?.state
    ).toBe('pending')
  })

  it('keeps a pending receipt whose accepted Dispatch still runs on a paired server', () => {
    db = new OrchestrationDb(':memory:')
    activeRemoteDispatch('ctx_remote000001')
    beginPending(
      'request_remote',
      JSON.stringify({ accepted: { taskId: TASK, dispatchId: 'ctx_remote000001' } })
    )

    expect(db.reconcileStalePendingMutationReceipts()).toBe(0)
  })

  it('leaves the effect-free worker_done checkpoint for replay to resume', () => {
    db = new OrchestrationDb(':memory:')
    beginPending('request_worker_done', JSON.stringify({ pending: { effectFree: 'worker_done' } }))

    expect(db.reconcileStalePendingMutationReceipts()).toBe(0)
  })

  it('does not touch a pending receipt inside the reconciliation window', () => {
    db = new OrchestrationDb(':memory:')
    const callerFingerprint = db.getOrCreateLocalMutationCallerFingerprint()
    db.beginMutationReceipt({
      callerFingerprint,
      requestId: 'request_recent',
      method: METHOD,
      payloadHash: 'hash'
    })

    expect(db.reconcileStalePendingMutationReceipts()).toBe(0)
  })

  it('frees the ledger after abandoned receipts fill it', () => {
    db = new OrchestrationDb(':memory:')
    const callerFingerprint = db.getOrCreateLocalMutationCallerFingerprint()
    const insert = db.db.prepare(
      `INSERT INTO mutation_receipts (
         caller_fingerprint, request_id, method, payload_hash, state, updated_at
       ) VALUES (?, ?, ?, 'hash', 'pending', datetime('now', ?))`
    )
    db.db.exec('BEGIN IMMEDIATE')
    try {
      for (let index = 0; index < 10_000; index++) {
        insert.run(callerFingerprint, `request_${index}`, METHOD, OLD)
      }
      db.db.exec('COMMIT')
    } catch (error) {
      db.db.exec('ROLLBACK')
      throw error
    }

    expect(() =>
      db.beginMutationReceipt({
        callerFingerprint,
        requestId: 'request_new',
        method: METHOD,
        payloadHash: 'hash'
      })
    ).toThrow(/ledger is full/)

    expect(db.reconcileStalePendingMutationReceipts()).toBe(10_000)
    expect(
      db.beginMutationReceipt({
        callerFingerprint,
        requestId: 'request_new',
        method: METHOD,
        payloadHash: 'hash'
      }).disposition
    ).toBe('started')
  })
})
