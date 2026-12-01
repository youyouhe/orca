// Read-only request-show resolves mutations whose response was lost in transit.

export const MUTATION_REQUEST_STATES = ['completed', 'pending', 'abandoned', 'absent'] as const

export type OrchestrationMutationRequestState = (typeof MUTATION_REQUEST_STATES)[number]

export type OrchestrationMutationRequestShowResult = {
  requestId: string
  state: OrchestrationMutationRequestState
  method?: string
  createdAt?: string
  updatedAt?: string
  receipt?: unknown
  /** The record exists, but nothing can say whether the operation took effect. */
  abandoned?: boolean
  // Ship absent’s ambiguous interpretation so callers cannot silently soften it.
  interpretation: string
}

/** A receipt reconciliation closed without a result: a replay returns it instead of running again. */
export function isAbandonedMutationReceipt(receipt: unknown): boolean {
  return Boolean(
    receipt &&
    typeof receipt === 'object' &&
    !Array.isArray(receipt) &&
    'abandoned' in receipt &&
    receipt.abandoned === true
  )
}

export function describeMutationRequestState(params: {
  requestId: string
  state: OrchestrationMutationRequestState
  method?: string
}): string {
  const { requestId, state, method } = params
  if (state === 'completed') {
    return `Request ${requestId} already took effect${method ? ` (${method})` : ''}. Replaying it with --retry-request ${requestId} returns the recorded outcome and starts nothing new.`
  }
  if (state === 'abandoned') {
    return `Request ${requestId} has a record${method ? ` (${method})` : ''}, but its outcome is unknown: no active Dispatch still owned it after the reconciliation window, so Orca marked it abandoned. Replaying it with --retry-request ${requestId} returns this record and starts nothing new; inspect the Task or Dispatch it named before assuming it did not happen.`
  }
  if (state === 'pending') {
    return `Request ${requestId} has a record${method ? ` (${method})` : ''} but its outcome is not recorded yet. The original mutation may still be running, or Orca may have restarted before recording its outcome. Wait for the original command when it is still running; otherwise replay it with --retry-request ${requestId}. Do not issue a fresh mutation.`
  }
  return `No receipt for request ${requestId} under this caller identity. It never reached this Orca runtime, failed before recording anything, or its receipt was pruned. Absent is not proof that nothing happened.`
}
