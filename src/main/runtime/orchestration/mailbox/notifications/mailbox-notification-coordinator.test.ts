import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationMailboxNotificationCoordinator } from './mailbox-notification-coordinator'
import { setStructuredMailHostEnsure } from '../structured-pointer/structured-mail-host-ensure'
import type { OrchestrationStructuredMailboxPointerDelivery } from '../structured-pointer/structured-mailbox-pointer-delivery'

type Lane = OrchestrationStructuredMailboxPointerDelivery<{ typeFilter: string[] | undefined }>

const CHAT = testOrcaSessionId('8a4d4c55-1f7e-4c55-9d43-1b1a8c3c0a30')

afterEach(() => setStructuredMailHostEnsure(null))

function coordinator(
  db: OrchestrationDb,
  structured: { deliverForHandle: (handle: string) => boolean }
) {
  return new OrchestrationMailboxNotificationCoordinator<{ typeFilter: string[] | undefined }>({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverForHandle never reads the owner; only terminal delivery does.
    mailboxOwner: {} as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverForHandle never falls back to the PTY lane once the structured lane owns the mail.
    pointerDelivery: { deliverForHandle: vi.fn() } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test drives only the lane's delivery answer.
    structuredPointerDelivery: structured as unknown as Lane,
    getDb: () => db,
    getTerminalForHandle: () => null,
    getPaneKeyForHandle: () => undefined,
    getMessageWaiters: () => undefined,
    hasTerminalHandle: () => false,
    deliverForHandle: vi.fn(),
    notifyMessageArrived: vi.fn(),
    resolveMessageWaiters: vi.fn()
  })
}

describe('the delivery edge’s chat-host install', () => {
  it('installs a missing host, then reruns an unverifiable mailbox once', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'chat work',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: CHAT
      })
      const calls: string[] = []
      let ownsMail = false
      let ensureCalls = 0
      setStructuredMailHostEnsure(async () => {
        ensureCalls += 1
        ownsMail = true
      })
      const lane = coordinator(db, {
        deliverForHandle: (handle) => {
          calls.push(handle)
          return ownsMail
        }
      })

      lane.deliverForHandle(`run:${run.id}`)
      expect(calls).toEqual([`run:${run.id}`])

      await vi.waitFor(() => expect(calls).toHaveLength(2))
      expect(ensureCalls).toBe(1)
    } finally {
      db.close()
    }
  })

  it('delivers a repointed bot Run mailbox instead of the stale one', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const calls: string[] = []
      const lane = coordinator(db, {
        deliverForHandle: (handle) => {
          calls.push(handle)
          return true
        }
      })
      lane.staleBotRunMailRepoint = (handle) => (handle === 'run:stale' ? 'run:current' : null)

      lane.deliverForHandle('run:stale')

      expect(calls).toEqual(['run:current'])
    } finally {
      db.close()
    }
  })
})
