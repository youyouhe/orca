// A bot Run still bound to a terminal it no longer answers from parks its mail forever. Once the
// bot's current chat owns a newer Run, move only its still-open requests there; settled ones stay.

import type { OrchestrationDb } from '../orchestration-db'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { currentRunCoordinatorOrcaSessionId } from './run-coordinator-orca-session'
import { setStructuredMailHostEnsure } from '../../mailbox/structured-pointer/structured-mail-host-ensure'

export type StaleBotRunMailHost = {
  /** The bot's current chat session, or null when the bot has none here. */
  botChatSessionId: (botId: string) => string | null
  /** A terminal this runtime still holds; a stale binding names one it no longer does. */
  isTerminalLive?: (handle: string) => boolean
}

/** The bot whose open requests this Run mailbox holds, when exactly one bot owns them. */
function pendingBotIds(db: OrchestrationDb, runId: string): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query projects bot_requests.to_bot_id, which the schema pins to TEXT.
  const rows = db.db
    .prepare(
      `SELECT DISTINCT r.to_bot_id AS bot_id
       FROM messages m
       JOIN bot_requests r ON r.message_id = m.id
       LEFT JOIN bot_request_outcomes o ON o.message_id = m.id
       WHERE m.to_handle = ? AND m.read = 0
         AND m.delivery_contract = 'current_delivery'
         AND m.pointer_enter_pending = 0
         AND o.message_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id)`
    )
    .all(`run:${runId}`) as { bot_id: string }[]
  return rows.map((row) => row.bot_id)
}

/** Point a bot Run's open requests at the bot's current chat Run; the Run id moved to, or null. */
export function repointStaleBotRunMail(
  db: OrchestrationDb,
  runId: string,
  host: StaleBotRunMailHost
): string | null {
  const run = db.getRunRaw(runId)
  // A retired Run has no binding to move, and a chat-owned Run already reaches its chat.
  if (!run || run.legacy === 1 || run.coordinator_handle === null) {
    return null
  }
  if (currentRunCoordinatorOrcaSessionId(run) !== null) {
    return null
  }
  if (host.isTerminalLive?.(run.coordinator_handle) === true) {
    return null
  }
  // Several bots' mail in one Run leaves no single current chat to move it to.
  const botIds = pendingBotIds(db, runId)
  if (botIds.length !== 1) {
    return null
  }
  const chatSessionId = host.botChatSessionId(botIds[0])
  if (!chatSessionId || !isOrcaSessionId(chatSessionId)) {
    return null
  }
  const current = db.getCurrentRunForCoordinator({
    orcaSessionId: chatSessionId,
    paneKey: null,
    terminalHandle: null
  })
  if (
    !current ||
    current.id === runId ||
    currentRunCoordinatorOrcaSessionId(current) !== chatSessionId
  ) {
    return null
  }
  const moved = db.db
    .prepare(
      `UPDATE messages
       SET to_handle = ?, delivered_at = NULL, pointer_enter_pending = 0,
           pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE read = 0 AND delivery_contract = 'current_delivery'
         AND to_handle = ?
         AND id IN (
           SELECT m.id
           FROM messages m
           JOIN bot_requests r ON r.message_id = m.id
           LEFT JOIN bot_request_outcomes o ON o.message_id = m.id
           WHERE m.to_handle = ? AND m.read = 0
             AND m.delivery_contract = 'current_delivery'
             AND m.pointer_enter_pending = 0
             AND o.message_id IS NULL
             AND r.to_bot_id = ?
             AND NOT EXISTS (SELECT 1 FROM structured_mail_sends s WHERE s.message_id = m.id)
         )`
    )
    .run(`run:${current.id}`, `run:${runId}`, `run:${runId}`, botIds[0])
  return Number(moved.changes) > 0 ? current.id : null
}

/** The delivery edge's spelling: a `run:` mailbox handle, and the runtime's live terminals and bots. */
export type StaleBotRunMailRuntime = {
  getExistingOrchestrationDb: () => OrchestrationDb | null
  getTerminalLivenessVerdict: (handle: string) => { status: string } | null
  bots: { list: () => readonly { id: string; chatSessionId: string | null }[] }
}

export function repointStaleBotRunMailHandle(
  runtime: StaleBotRunMailRuntime,
  mailboxHandle: string
): string | null {
  const db = runtime.getExistingOrchestrationDb()
  if (!db || !mailboxHandle.startsWith('run:')) {
    return null
  }
  try {
    const toRunId = repointStaleBotRunMail(db, mailboxHandle.slice('run:'.length), {
      botChatSessionId: (botId) =>
        runtime.bots.list().find((bot) => bot.id === botId)?.chatSessionId ?? null,
      // Only a bound terminal this runtime still sees alive keeps its mail.
      isTerminalLive: (handle) => runtime.getTerminalLivenessVerdict(handle)?.status === 'live'
    })
    return toRunId ? `run:${toRunId}` : null
  } catch (error) {
    console.warn('[orchestration] failed to repoint a stale bot Run', mailboxHandle, error)
    return null
  }
}

/** One call from the runtime: both hooks the mail delivery edge needs from it. */
export function installStaleBotRunMailDelivery(
  runtime: StaleBotRunMailRuntime & {
    ensureStructuredAgentSessionHost: () => Promise<void>
  },
  notifications: { staleBotRunMailRepoint: ((handle: string) => string | null) | null }
): void {
  setStructuredMailHostEnsure(() => runtime.ensureStructuredAgentSessionHost())
  notifications.staleBotRunMailRepoint = (handle) => repointStaleBotRunMailHandle(runtime, handle)
}
