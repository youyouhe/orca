import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { failedDependencyIds } from './failed-dependency-propagation'

describe('failed dependency propagation', () => {
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  it('blocks direct pending dependents of a failed Task, once', () => {
    db = new OrchestrationDb(':memory:')
    const dependency = db.createTask({ runId: 'run_legacy_local', spec: 'dependency' })
    const downstream = db.createTask({
      runId: 'run_legacy_local',
      spec: 'downstream',
      deps: [dependency.id]
    })
    const further = db.createTask({
      runId: 'run_legacy_local',
      spec: 'further downstream',
      deps: [downstream.id]
    })

    db.updateTaskStatus(dependency.id, 'failed')

    expect(db.getTask(downstream.id)).toMatchObject({
      status: 'blocked',
      result: `Blocked by failed dependency ${dependency.id}.`
    })
    expect(db.getTask(further.id)?.status).toBe('pending')
    expect(failedDependencyIds(db.db, downstream.deps)).toEqual([dependency.id])
    const late = db.createTask({
      runId: 'run_legacy_local',
      spec: 'created after the failure',
      deps: [dependency.id]
    })
    expect(late).toMatchObject({
      status: 'blocked',
      result: `Blocked by failed dependency ${dependency.id}.`
    })
  })
})
