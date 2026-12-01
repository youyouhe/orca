import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { sweepTimedOutDecisionGates } from '../maintenance/decision-gate-sweep'

const MINUTE = 60_000
const NOW = Date.parse('2026-01-01T00:20:00.000Z')
const AGED = '2026-01-01T00:00:00.000Z'
const PANE_LEAF = '11111111-1111-4111-8111-111111111111'

describe('decision gate timeout', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  it('times out an unanswered gate, unblocks its Task, and tells the Run once', () => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'needs a decision',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: `tab_coordinator:${PANE_LEAF}`
    })
    const task = db.createTask({ runId: run.id, spec: 'blocked on a person' })
    const gate = db.createGate({ taskId: task.id, question: 'Proceed?' })
    db.db.prepare('UPDATE decision_gates SET created_at = ? WHERE id = ?').run(AGED, gate.id)
    const notify = vi.fn()

    const swept = sweepTimedOutDecisionGates(db, { timeoutMs: 10 * MINUTE, now: NOW, notify })

    expect(swept.map((row) => row.id)).toEqual([gate.id])
    expect(db.getGate(gate.id)).toMatchObject({ status: 'timeout', resolution: 'timeout' })
    expect(db.getTask(task.id)?.status).toBe('ready')
    expect(db.getMessageById(`msg_orchestration_gate_timeout_${gate.id}`)).toBeDefined()
    expect(notify).toHaveBeenCalledTimes(1)
    expect(sweepTimedOutDecisionGates(db, { timeoutMs: 10 * MINUTE, now: NOW, notify })).toEqual([])
    expect(notify).toHaveBeenCalledTimes(1)
  })
})
