import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { reconcileStaleStartingAttachments } from './remote-dispatch-attachment-start-reconcile'

const open: OrchestrationDb[] = []

afterEach(() => {
  open.splice(0).forEach((db) => db.close())
})

function dbWithAttachment(
  dispatchId: string,
  state: string,
  fields: { stage?: string; effects?: unknown[]; ageSeconds?: number } = {}
): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  open.push(db)
  db.db
    .prepare(
      `INSERT INTO remote_dispatch_attachments (
         dispatch_id, task_id, home_peer_fingerprint, runtime_epoch, state, stage, effects, updated_at
       ) VALUES (?, 'task_half', 'fp_home', 'epoch_box', ?, ?, ?, datetime('now', ?))`
    )
    .run(
      dispatchId,
      state,
      fields.stage ?? 'accepted',
      JSON.stringify(fields.effects ?? []),
      `-${fields.ageSeconds ?? 0} seconds`
    )
  return db
}

describe('an attachment left starting past its attach deadline', () => {
  it('becomes start_unknown with its stage and effects kept', () => {
    const db = dbWithAttachment('ctx_stale', 'starting', {
      stage: 'worktree_created',
      effects: [{ kind: 'worktree', id: 'wt_1' }],
      ageSeconds: 200
    })

    expect(reconcileStaleStartingAttachments(db)).toBe(1)

    const row = db.getRemoteDispatchAttachment('ctx_stale')
    expect(row).toMatchObject({
      state: 'start_unknown',
      stage: 'worktree_created'
    })
    expect(JSON.parse(row?.effects ?? '[]')).toEqual([{ kind: 'worktree', id: 'wt_1' }])
  })

  it('leaves a starting attachment its driver still updates alone', () => {
    const db = dbWithAttachment('ctx_live', 'starting', { ageSeconds: 5 })

    expect(reconcileStaleStartingAttachments(db)).toBe(0)
    expect(db.getRemoteDispatchAttachment('ctx_live')?.state).toBe('starting')
  })

  it('does not touch a settled or ready attachment', () => {
    const db = dbWithAttachment('ctx_ready', 'ready', { ageSeconds: 600 })

    expect(reconcileStaleStartingAttachments(db)).toBe(0)
    expect(db.getRemoteDispatchAttachment('ctx_ready')?.state).toBe('ready')
  })
})
