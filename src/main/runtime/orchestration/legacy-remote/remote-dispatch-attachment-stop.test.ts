import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'

const open: OrchestrationDb[] = []

afterEach(() => {
  open.splice(0).forEach((db) => db.close())
})

function dbWithAttachment(dispatchId: string, state: string): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  open.push(db)
  db.db
    .prepare(
      `INSERT INTO remote_dispatch_attachments (
         dispatch_id, task_id, home_peer_fingerprint, runtime_epoch, state, stage, effects
       ) VALUES (?, 'task_half', 'fp_home', 'epoch_box', ?, 'worktree_created', ?)`
    )
    .run(dispatchId, state, JSON.stringify([{ kind: 'worktree', id: 'wt_1' }]))
  return db
}

describe('a stop may re-enter from every live half-state', () => {
  for (const state of ['starting', 'stopping', 'stop_unknown']) {
    it(`drives ${state} into stopping without losing its effects`, () => {
      const db = dbWithAttachment(`ctx_${state}`, state)

      const begun = db.beginRemoteAttachmentStop(`ctx_${state}`)

      expect(begun.state).toBe('stopping')
      expect(begun.stage).toBe('stop_requested')
      expect(JSON.parse(begun.effects)).toEqual([{ kind: 'worktree', id: 'wt_1' }])
    })
  }

  it('still returns a settled attachment unchanged', () => {
    const db = dbWithAttachment('ctx_stopped', 'stopped')

    expect(db.beginRemoteAttachmentStop('ctx_stopped').state).toBe('stopped')
  })
})
