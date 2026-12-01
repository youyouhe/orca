import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { openRemoteRunLink, type RemoteRunLinkRow } from './remote-run-links'
import { getRemotePlacement, reserveRemotePlacement } from './remote-placements'
import { releaseStaleReservedPlacements } from './remote-placement-reservation-release'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

describe('a reservation whose start died before the server answered', () => {
  let db: OrchestrationDb
  let link: RemoteRunLinkRow

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    const runId = db.createRun({
      objective: 'o',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    link = openRemoteRunLink(db, runId, SERVER)
  })
  afterEach(() => db.close())

  function reserve(taskId: string, create: boolean): void {
    reserveRemotePlacement(db, {
      link,
      taskId,
      requestKey: `key_${taskId}`,
      ...(create ? { create: { spec: 'work' } } : {}),
      creator: { kind: 'system' }
    })
  }

  function age(taskId: string, seconds: number): void {
    db.db
      .prepare(`UPDATE remote_placements SET created_at = datetime('now', ?) WHERE task_id = ?`)
      .run(`-${seconds} seconds`, taskId)
  }

  it('frees a Task the start created, which ends failed as any start that dies after creating one', () => {
    reserve('task_fresh', true)
    age('task_fresh', 11 * 60)

    expect(releaseStaleReservedPlacements(db)).toBe(1)

    expect(getRemotePlacement(db, 'task_fresh')).toBeUndefined()
    expect(db.getTask('task_fresh')?.status).toBe('failed')
  })

  it('returns an existing Task to its prior status instead of failing it', () => {
    const runId = link.run_id
    db.createTask({ id: 'task_existing', spec: 'work', runId })
    reserve('task_existing', false)
    age('task_existing', 11 * 60)

    expect(releaseStaleReservedPlacements(db)).toBe(1)

    expect(getRemotePlacement(db, 'task_existing')).toBeUndefined()
    expect(db.getTask('task_existing')?.status).toBe('ready')
  })

  it('leaves a fresh reservation and one the server already accepted', () => {
    reserve('task_fresh', true)
    reserve('task_accepted', true)
    db.db
      .prepare(
        `UPDATE remote_placements SET state = 'accepted', dispatch_id = 'ctx_done' WHERE task_id = ?`
      )
      .run('task_accepted')
    age('task_accepted', 11 * 60)

    expect(releaseStaleReservedPlacements(db)).toBe(0)
    expect(getRemotePlacement(db, 'task_fresh')?.state).toBe('reserved')
    expect(getRemotePlacement(db, 'task_accepted')?.dispatch_id).toBe('ctx_done')
  })
})
