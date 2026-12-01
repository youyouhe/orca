import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AGENT_SESSION_NOT_ATTACHED } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-refusals'
import { OrchestrationDb } from '../../db/orchestration-db'
import { selectOwnedMail } from '../../structured-mail-owner-narrowing'
import { createStructuredMailboxPointerHost } from './structured-mailbox-pointer-host'
import { setStructuredMailHostEnsure } from './structured-mail-host-ensure'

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

  it('does not select held mail for a chat', () => {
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

      const selected = selectOwnedMail(
        { host: { mailHeld: () => true }, getMessageWaiters: () => undefined },
        {
          db,
          mailboxHandle: mailbox,
          reservedTypes: undefined,
          sessionId: CHAT,
          offerable: () => true
        }
      )

      expect(selected).toEqual([])
      expect(db.getStructuredMailSends(mailbox)).toEqual([])
      expect(db.getMessageById(message.id)?.read).toBe(0)
    } finally {
      db.close()
    }
  })
})
