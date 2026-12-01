import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AGENT_SESSION_NOT_ATTACHED } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-refusals'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createStructuredMailboxPointerHost } from './structured-mailbox-pointer-host'
import { setStructuredMailHostEnsure } from './structured-mail-host-ensure'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
import type { StructuredMailboxPointerHost } from './structured-mailbox-pointer-host-contract'

const CHAT = testOrcaSessionId('8a4d4c55-1f7e-4c55-9d43-1b1a8c3c0a20')

afterEach(() => {
  setStructuredAgentSessionHost(null)
  setStructuredMailHostEnsure(null)
})

function fakeHost(send: (caller: unknown, envelope: unknown) => Promise<unknown>) {
  return {
    send,
    waitForSendSettlement: async () => undefined,
    deps: { store: { getConversation: () => ({ currentFence: 7 }) } }
  }
}

function install(host: ReturnType<typeof fakeHost>): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendAgentTurn reads only send/waitForSendSettlement, which the fake supplies.
  setStructuredAgentSessionHost(host as never)
}

function mailInput() {
  return {
    sessionId: CHAT,
    dispatchId: null,
    operationId: 'op-1',
    expectedRuntimeFence: 1,
    body: {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'hi' }]
    },
    stillOwed: () => true
  }
}

describe('installing a chat host on the delivery edge', () => {
  it('installs a missing host before sending', async () => {
    const sends: unknown[] = []
    const ensureHost = vi.fn(async () => {
      install(
        fakeHost(async () => {
          sends.push('send')
          return { ok: true, value: { clientMessageId: 'm1' } }
        })
      )
    })
    setStructuredMailHostEnsure(ensureHost)

    const outcome = await createStructuredMailboxPointerHost().send(mailInput())

    expect(outcome).toEqual({ kind: 'sent', state: 'unknown' })
    expect(ensureHost).toHaveBeenCalledTimes(1)
    expect(sends).toHaveLength(1)
  })

  it('installs once and sends again when the chat answers unattached', async () => {
    const firstSends: unknown[] = []
    const retriedSends: unknown[] = []
    install(
      fakeHost(async () => {
        firstSends.push('send')
        return { ok: false, refusal: AGENT_SESSION_NOT_ATTACHED }
      })
    )
    const ensureHost = vi.fn(async () => {
      install(
        fakeHost(async () => {
          retriedSends.push('send')
          return { ok: true, value: { clientMessageId: 'm1' } }
        })
      )
    })
    setStructuredMailHostEnsure(ensureHost)

    const outcome = await createStructuredMailboxPointerHost().send(mailInput())

    expect(outcome).toEqual({ kind: 'sent', state: 'unknown' })
    expect(ensureHost).toHaveBeenCalledTimes(1)
    expect(firstSends).toHaveLength(1)
    expect(retriedSends).toHaveLength(1)
  })

  it('does not hand held mail to a chat', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'chat work',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: CHAT
      })
      const mailbox = `run:${run.id}`
      const message = db.insertMessage({
        runId: run.id,
        from: 'asker',
        to: mailbox,
        subject: 'wait',
        type: 'handoff'
      })
      const sends: unknown[] = []
      const lane = new OrchestrationStructuredMailboxPointerDelivery<{
        typeFilter: string[] | undefined
      }>({
        getDb: () => db,
        getMessageWaiters: () => undefined,
        resolveStructuredTarget: () => ({ sessionId: CHAT, dispatchId: null }),
        getCliCommand: () => 'orca-dev',
        senderSnapshot: () => ({ name: 'asker', agent: 'claude' }),
        host: {
          send: async () => {
            sends.push('send')
            return { kind: 'queued' }
          },
          observe: async () => ({ kind: 'accepted' }),
          wakeQueue: () => {},
          withdraw: async () => ({ kind: 'unreadable' }),
          currentFence: () => 1,
          watchJournal: () => () => {},
          mailHeld: () => true
        } satisfies StructuredMailboxPointerHost
      })

      lane.deliverForHandle(mailbox)
      // The lane delivers on its own microtasks; a held chat must still never reach send.
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(sends).toEqual([])
      expect(db.getStructuredMailSends(mailbox)).toEqual([])
      expect(db.getMessageById(message.id)?.read).toBe(0)
    } finally {
      db.close()
    }
  })
})
