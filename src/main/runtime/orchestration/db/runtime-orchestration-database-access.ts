import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import { getWorkerTerminalAutoReleaseScheduler } from '../terminal-authority/release/worker-terminal-auto-release-scheduler'
import { OrchestrationDb } from './orchestration-db'
import { OrchestrationDbMaintenance } from './maintenance/orchestration-db-maintenance'
import { structuredWorkerSession } from '../terminal-authority/structured-sessions/structured-worker-authority'
import { structuredWorkerIdentityFromRow } from '../terminal-authority/structured-sessions/structured-worker-identity'
import { isStructuredWorkerHandle } from '../../../../shared/orchestration/workers/structured-worker-handle'
import { committedHandBackTypes, type MailHandBack } from './messages/helper-mailbox-hand-back'
import { existsSync } from 'node:fs'
import { structuredMailboxCustody } from '../mailbox/routing/structured-session-mail-target'
import { closeOrphanedTerminalApprovals } from '../workers/approvals/terminal-approval-orphans'
import { OrcaRuntimeWithAutomationApiOperations } from '../../workspaces/persisted-surfaces/automation-api-operations'
import { onStructuredAgentSessionHostChanged } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export abstract class RuntimeOrchestrationDatabaseAccess extends OrcaRuntimeWithAutomationApiOperations {
  private orchestrationDbMaintenance: OrchestrationDbMaintenance | undefined
  private stopStructuredHostMailRedrive: (() => void) | null = null

  abstract ensureOrchestrationFederationRelay(
    runId?: string,
    options?: { keepAwake?: boolean }
  ): void

  protected abstract scheduleRestoredMessageRepoints(): void
  protected abstract publishSleepingMail(scope?: { mailboxes?: Iterable<string> }): void
  protected abstract owesAnySleepingMail(): boolean

  abstract hasLiveTerminalForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): boolean

  /** Mail a worker left unread when it reported before a restart still continues it. */
  protected abstract continueRestoredWorkerMail(db: OrchestrationDb): void

  // Defer until userData is final; tests can inject an in-memory DB.
  getOrchestrationDb(): OrchestrationDb {
    if (!this._orchestrationDb) {
      const db = new OrchestrationDb(this.orchestrationDbPath())
      this._orchestrationDb = db
      this.orchestrationDbMaintenance = new OrchestrationDbMaintenance(
        db,
        (dispatchId) => isReleasedChatReadable(db, dispatchId),
        {
          isLiveHandle: (handle) => this.isLiveOrchestrationHandle(handle),
          isLivePane: (paneKey) => this.hasLiveTerminalForPaneKey(paneKey),
          waitedMailboxes: () => this.messageWaiters.map.keys()
        },
        {
          currentRuntimeEpoch: () => this.getRuntimeId(),
          staleWorkerAfterMs: durationFromEnv('ORCA_ORCHESTRATION_STALE_WORKER_MS'),
          gateTimeoutMs: durationFromEnv('ORCA_ORCHESTRATION_GATE_TIMEOUT_MS'),
          notify: (handle, messageType) => this.notifyMessageArrived(handle, messageType)
        }
      )
      this.orchestrationDbMaintenance.start()
      this.bindMailHandBack(this._orchestrationDb)
      this.bindCrewChanges(this._orchestrationDb)
      this.bindStructuredHostMailRedrive(this._orchestrationDb)
      this.ensureOrchestrationFederationRelay()
      this.scheduleRestoredMessageRepoints()
      this.bindWorkerTerminalAutoRelease(this._orchestrationDb)
      // Recover deadlines armed before a restart.
      getWorkerTerminalAutoReleaseScheduler(this).rearm()
      this.continueRestoredWorkerMail(this._orchestrationDb)
      // No terminal prompt's hold survives a restart; its card must not stay answerable.
      closeOrphanedTerminalApprovals(this._orchestrationDb)
    }
    return this._orchestrationDb
  }

  /** The database, opened only if it already exists: a profile without one has no mail to redrive. */
  getExistingOrchestrationDb(): OrchestrationDb | null {
    return this._orchestrationDb || existsSync(this.orchestrationDbPath())
      ? this.getOrchestrationDb()
      : null
  }

  setOrchestrationDb(db: OrchestrationDb): void {
    this.orchestrationDbMaintenance?.stop()
    this.orchestrationDbMaintenance = undefined
    this.orchestrationFederation.resetForDatabaseChange()
    this.mailPointerRepointScheduler.clear()
    this._orchestrationDb = db
    this.bindMailHandBack(db)
    this.bindCrewChanges(db)
    this.bindStructuredHostMailRedrive(db)
    this.ensureOrchestrationFederationRelay()
    this.scheduleRestoredMessageRepoints()
    this.bindWorkerTerminalAutoRelease(db)
  }

  /** Whether anyone can still read this mailbox: a waiter, an open terminal or a reachable chat. */
  private isLiveOrchestrationHandle(handle: string): boolean {
    return (
      this.messageWaiters.has(handle) ||
      this.orchestrationMailboxDeliveryTarget.reachesOpenTerminal(handle) ||
      structuredMailboxCustody(handle, this._orchestrationDb) !== 'elsewhere'
    )
  }

  /** A host installed after the database opened can verify custody the first repoint could not. */
  private bindStructuredHostMailRedrive(db: OrchestrationDb): void {
    this.stopStructuredHostMailRedrive?.()
    const stop = onStructuredAgentSessionHostChanged(() => {
      if (this._orchestrationDb === db) {
        this.scheduleRestoredMessageRepoints()
      }
    })
    this.stopStructuredHostMailRedrive = stop
    db.onClose(() => {
      if (this.stopStructuredHostMailRedrive === stop) {
        this.stopStructuredHostMailRedrive = null
      }
      stop()
    })
  }

  private bindMailHandBack(db: OrchestrationDb): void {
    db.mailReadListener = (mailboxes) =>
      queueMicrotask(() => {
        if (this._orchestrationDb === db) {
          this.publishSleepingMail({ mailboxes })
        }
      })
    // Nobody asleep: a read can release no sleeping-mail hold, so it costs nothing extra.
    db.mailReadWanted = () => this.owesAnySleepingMail()
    db.mailHandBackListener = (handBack) => this.offerHandedBackMail(db, handBack)
  }

  /** Wakes the Run for helper mail its creator's settlement moved there, once that committed. */
  private offerHandedBackMail(db: OrchestrationDb, handBack: MailHandBack): void {
    // A replaced database's consumers belong to another runtime.
    if (this._orchestrationDb !== db) {
      return
    }
    try {
      if (db.db.isTransaction) {
        this.mailPointerRepointScheduler.schedule(handBack.mailbox)
        return
      }
      // Re-read committed rows so rolled-back settlements wake nobody.
      for (const type of committedHandBackTypes(db, handBack)) {
        this.notifyMessageArrived(handBack.mailbox, type)
      }
    } catch (error) {
      console.warn('[orchestration] failed to offer handed-back helper mail', error)
      this.mailPointerRepointScheduler.schedule(handBack.mailbox)
    }
  }
}

/** Whether a released chat worker's reference read would find its chat on this host. */
function isReleasedChatReadable(db: OrchestrationDb, dispatchId: string): boolean {
  const handle =
    db.getWorkerDispatch(dispatchId)?.agent_terminal_handle ??
    db.getDispatchContextById(dispatchId)?.assignee_handle
  const row =
    handle && isStructuredWorkerHandle(handle) ? db.getWorkerTerminalResourceByHandle(handle) : null
  // From the row, not the identity registry: released workers must stay unregistered.
  const identity = row ? structuredWorkerIdentityFromRow(row) : null
  return identity !== null && structuredWorkerSession(identity).kind === 'here'
}

/** A positive millisecond interval from the environment; unset or malformed keeps the default. */
function durationFromEnv(name: string): number | undefined {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : undefined
}
