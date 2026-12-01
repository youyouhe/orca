import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../orchestration-db'

const CHAT = testOrcaSessionId('8a4d4c55-1f7e-4c55-9d43-1b1a8c3c0a01')

let db: OrchestrationDb
afterEach(() => db.close())

describe('counting a Run mailbox’s queued mail', () => {
  it('counts only undelivered messages addressed to that Run mailbox', () => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'chat work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CHAT
    })
    const mailbox = `run:${run.id}`
    const waiting = db.insertMessage({
      runId: run.id,
      from: 'bot',
      to: mailbox,
      subject: 'waiting'
    })
    const delivered = db.insertMessage({
      runId: run.id,
      from: 'bot',
      to: mailbox,
      subject: 'delivered'
    })
    const other = db.createRun({
      objective: 'other work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId('8a4d4c55-1f7e-4c55-9d43-1b1a8c3c0a02')
    })
    db.insertMessage({
      runId: other.id,
      from: 'bot',
      to: `run:${other.id}`,
      subject: 'other'
    })
    db.markAsDelivered([delivered.id], mailbox)

    expect(db.countUndeliveredRunMailbox(run.id)).toBe(1)
    expect(db.countUndeliveredRunMailbox(other.id)).toBe(1)
    expect(db.getMessageById(waiting.id)).toMatchObject({ delivered_at: null })
  })
})
