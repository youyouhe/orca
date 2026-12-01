// Whether a send to a chat-owned Run mailbox has anyone to read it: an unattached chat with no
// automatic wake leaves the mail queued, so the receipt says that instead of implying delivery.

import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { readStructuredMailAdmitFacts } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import type { SendRecipientWarning } from './recipient-routing'

export type RunMailboxAttendance = {
  /** The chat that reads the Run; null when custody names nobody here. */
  chat: { attached: boolean; fenced: boolean } | null
  /** Custody cannot be read now, so attendance is not provable either way. */
  unknown: boolean
  /** Orca is already waking or resuming a slept pane for this mailbox. */
  waking: boolean
}

/** No reader now and none Orca can wake for it: mail stays in the mailbox. */
export function runMailboxUnattended(attendance: RunMailboxAttendance): boolean {
  if (attendance.unknown || attendance.waking) {
    return false
  }
  if (!attendance.chat) {
    return true
  }
  return !attendance.chat.attached || !attendance.chat.fenced
}

type AttendanceRuntime = {
  readSleepingMailHold?: OrcaRuntimeService['readSleepingMailHold']
}

/** The receipt note for mail queued in a chat-owned Run mailbox no attached chat reads. Only a
 *  provable absence of a reader warns; an unreadable custody proves nothing. */
export async function unattendedRunRecipientWarning(
  runtime: AttendanceRuntime,
  db: OrchestrationDb,
  recipient: string
): Promise<SendRecipientWarning | null> {
  if (!recipient.startsWith('run:')) {
    return null
  }
  const run = db.getRun(recipient.slice('run:'.length))
  // Terminal-coordinated Runs already have the delivery-hold's own warning path.
  if (!run || run.coordinator_handle !== null) {
    return null
  }
  try {
    const custody = structuredMailboxCustody(recipient, db)
    const attendance: RunMailboxAttendance = {
      chat: null,
      unknown: custody === 'unverifiable',
      waking: false
    }
    if (typeof custody === 'object') {
      const facts = await readStructuredMailAdmitFacts(custody.sessionId)
      if (!facts) {
        return null
      }
      attendance.chat = { attached: facts.attached, fenced: facts.attached && facts.fenced }
    }
    const hold = await runtime.readSleepingMailHold?.(recipient)
    attendance.waking = hold?.kind === 'asleep' && (hold.waking === true || hold.resuming === true)
    if (!runMailboxUnattended(attendance)) {
      return null
    }
    return {
      code: 'recipient_unattended',
      recipient,
      message: `Queued. ${recipient} has no one reading it now and no session Orca can wake for it; the message waits in that mailbox until its chat is opened.`
    }
  } catch (error) {
    console.warn('[orchestration] recipient attendance read failed', recipient, error)
    return null
  }
}

/** A stored receipt gains the note when the mail it points at landed in an unattended Run mailbox. */
export async function withUnattendedRunWarning(
  runtime: AttendanceRuntime,
  db: OrchestrationDb,
  receipt: unknown
): Promise<unknown> {
  const recipient = storedMessageHandle(receipt)
  const warning = recipient ? await unattendedRunRecipientWarning(runtime, db, recipient) : null
  if (!warning || typeof receipt !== 'object' || receipt === null) {
    return receipt
  }
  const prior = 'warnings' in receipt && Array.isArray(receipt.warnings) ? receipt.warnings : []
  return { ...receipt, warnings: [...prior, warning] }
}

function storedMessageHandle(receipt: unknown): string | null {
  if (!receipt || typeof receipt !== 'object' || !('message' in receipt)) {
    return null
  }
  const message = receipt.message
  return message && typeof message === 'object' && 'to_handle' in message
    ? typeof message.to_handle === 'string'
      ? message.to_handle
      : null
    : null
}
