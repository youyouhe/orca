import type { OrchestrationDb } from '../orchestration-db'
import type { DecisionGateRow } from '../orchestration-records'
import { exposeUtcTimestamp } from '../utc-timestamp'

/** A gate can wait for a person all day; a day of silence means nobody is going to answer this Run. */
export const DEFAULT_DECISION_GATE_TIMEOUT_MS = 24 * 60 * 60_000

export type DecisionGateSweepOptions = {
  timeoutMs?: number
  now?: number
  notify?: (handle: string, messageType: string) => void
}

/**
 * Times out pending gates nobody answered, unblocks their Tasks as `gate-resolve deny` does, and tells
 * the Run's coordinator once. A gate is claimed by the timeout write, so a later pass cannot report it again.
 */
export function sweepTimedOutDecisionGates(
  db: OrchestrationDb,
  options: DecisionGateSweepOptions = {}
): DecisionGateRow[] {
  const now = options.now ?? Date.now()
  const timeoutMs = options.timeoutMs ?? DEFAULT_DECISION_GATE_TIMEOUT_MS
  const timedOut: DecisionGateRow[] = []
  for (const gate of db.listGates({ status: 'pending' })) {
    const createdAt = Date.parse(exposeUtcTimestamp(gate.created_at) ?? '')
    if (!Number.isFinite(createdAt) || now - createdAt < timeoutMs) {
      continue
    }
    const timedOutGate = db.timeoutGate(gate.id)
    if (timedOutGate?.status !== 'timeout') {
      // Another writer resolved it between the read and the claim.
      continue
    }
    const task = db.getTask(gate.task_id)
    if (task?.status === 'blocked') {
      db.updateTaskStatus(gate.task_id, 'ready')
    }
    reportGateTimeout(db, timedOutGate, timeoutMs, options.notify)
    timedOut.push(timedOutGate)
  }
  return timedOut
}

/** The Run's coordinator hears once, under the gate's own id, so a replayed sweep adds no second mail. */
function reportGateTimeout(
  db: OrchestrationDb,
  gate: DecisionGateRow,
  timeoutMs: number,
  notify: ((handle: string, messageType: string) => void) | undefined
): void {
  if (!notify) {
    return
  }
  const run = db.getRun(gate.run_id)
  // Match escalateWorkerFailure's routing: a legacy Run has no Run mailbox, only its live coordinator.
  const to =
    run && run.legacy !== 1
      ? `run:${run.id}`
      : (db.getActiveCoordinatorRun()?.coordinator_handle ?? null)
  if (!to) {
    return
  }
  try {
    const message = db.insertMessage({
      id: `msg_orchestration_gate_timeout_${gate.id}`,
      from: 'orca',
      to,
      subject: 'Decision gate timed out',
      body: [
        `Decision gate ${gate.id} for task ${gate.task_id} waited ${describeDuration(timeoutMs)} without an answer.`,
        `Question: ${gate.question}`,
        'The Task was unblocked as a denied gate would be; answer or replace the gate if its decision still matters.'
      ].join('\n'),
      type: 'escalation',
      priority: 'high',
      payload: JSON.stringify({
        gateId: gate.id,
        taskId: gate.task_id,
        question: gate.question,
        timeoutMs
      }),
      runId: gate.run_id
    })
    notify(message.to_handle, message.type)
  } catch (error) {
    // A gate is already timed out; a failed notice must not make the sweep retry it.
    console.warn('[orchestration] reporting a timed out decision gate failed', gate.id, error)
  }
}

function describeDuration(ms: number): string {
  const hours = Math.round(ms / 3_600_000)
  return hours >= 1
    ? `${hours} hour${hours === 1 ? '' : 's'}`
    : `${Math.round(ms / 60_000)} minutes`
}
