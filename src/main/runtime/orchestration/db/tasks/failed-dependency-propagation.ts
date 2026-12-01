import type Database from '../../../../sqlite/sync-database'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { readStringColumn } from '../sqlite-row-value'

/** A Task's dependency ids, as `deps` stores them. */
export function parseTaskDeps(deps: string): string[] {
  try {
    const parsed: unknown = JSON.parse(deps)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** The direct dependencies among `depsJson` that have already failed. */
export function failedDependencyIds(db: Database.Database, depsJson: string): string[] {
  if (depsJson === '[]' || depsJson.trim() === '') {
    return []
  }
  return db
    .prepare(
      `SELECT id FROM tasks
        WHERE status = 'failed' AND id IN (SELECT value FROM json_each(?))
        ORDER BY rowid`
    )
    .all(depsJson)
    .flatMap((row) => {
      const id = readStringColumn(row, 'id')
      return id ? [id] : []
    })
}

/** One explicit layer: a failed Task's direct pending dependents cannot run, so they say why. */
export function blockPendingDependentsOfFailedTask(
  db: Database.Database,
  failedTaskId: string
): string[] {
  const reason = `Blocked by failed dependency ${failedTaskId}.`
  const blocked: string[] = []
  for (const row of db
    .prepare("SELECT id, deps FROM tasks WHERE status = 'pending' ORDER BY created_at, rowid")
    .all()) {
    const id = readStringColumn(row, 'id')
    const deps = readStringColumn(row, 'deps')
    if (!id || !deps || !parseTaskDeps(deps).includes(failedTaskId)) {
      continue
    }
    transitionLifecycleWithDb(db, {
      entity: 'task',
      id,
      from: 'pending',
      to: 'blocked',
      projection: { result: reason }
    })
    blocked.push(id)
  }
  return blocked
}
