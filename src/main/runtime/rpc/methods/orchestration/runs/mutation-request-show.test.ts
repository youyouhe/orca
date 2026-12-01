import { afterEach, describe, expect, it } from 'vitest'
import type { RpcContext } from '../../../core'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { ORCHESTRATION_MUTATION_REQUEST_METHODS } from './mutation-request-show'

const method = ORCHESTRATION_MUTATION_REQUEST_METHODS[0]!

describe('request-show telling an absent receipt from an unresolved one', () => {
  let db: OrchestrationDb

  afterEach(() => {
    db.close()
  })

  function show(request: string) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this read method only needs the DB and caller identity.
    const ctx = {
      runtime: { getOrchestrationDb: () => db },
      authenticatedCallerFingerprint: db.getOrCreateLocalMutationCallerFingerprint()
    } as RpcContext
    return method.handler({ request }, ctx)
  }

  it('says plainly that no record exists', () => {
    db = new OrchestrationDb(':memory:')
    const result = show('request_missing')
    expect(result.state).toBe('absent')
    expect(result.abandoned).toBeUndefined()
    expect(result.interpretation).toContain('No receipt')
  })

  it('says a pending record exists but its outcome is unknown', () => {
    db = new OrchestrationDb(':memory:')
    db.beginMutationReceipt({
      callerFingerprint: db.getOrCreateLocalMutationCallerFingerprint(),
      requestId: 'request_pending',
      method: 'orchestration.taskUpdate',
      payloadHash: 'hash'
    })
    const result = show('request_pending')
    expect(result.state).toBe('pending')
    expect(result.interpretation).toContain('has a record')
    expect(result.interpretation).not.toContain('No receipt')
  })

  it('reports a reconciled record as abandoned, not as a completed effect', () => {
    db = new OrchestrationDb(':memory:')
    const callerFingerprint = db.getOrCreateLocalMutationCallerFingerprint()
    db.beginMutationReceipt({
      callerFingerprint,
      requestId: 'request_abandoned',
      method: 'orchestration.taskUpdate',
      payloadHash: 'hash'
    })
    db.db
      .prepare(
        `UPDATE mutation_receipts SET updated_at = datetime('now', '-10 minutes')
         WHERE request_id = 'request_abandoned'`
      )
      .run()
    db.reconcileStalePendingMutationReceipts()

    const result = show('request_abandoned')
    expect(result.state).toBe('abandoned')
    expect(result.abandoned).toBe(true)
    expect(result.interpretation).toContain('outcome is unknown')
    expect(result.interpretation).not.toContain('already took effect')
  })
})
