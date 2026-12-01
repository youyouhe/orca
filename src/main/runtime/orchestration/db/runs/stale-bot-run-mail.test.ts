import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../orchestration-db'
import { repointStaleBotRunMail } from './stale-bot-run-mail'

const CHAT = testOrcaSessionId('8a4d4c55-1f7e-4c55-9d43-1b1a8c3c0a10')
const BOT = 'fleet'

let db: OrchestrationDb
afterEach(() => db.close())

function handoff(runId: string, botId = BOT) {
  return db.admitBotRequest({
    rootKey: `root-${runId}`,
    fromBotId: null,
    toBotId: botId,
    purpose: 'handoff',
    depth: 1,
    record: '{}',
    message: {
      from: 'dispatcher',
      to: `run:${runId}`,
      subject: 'take over the release',
      type: 'handoff',
      runId
    }
  })
}

function deadTerminalRun() {
  return db.createRun({
    objective: 'fleet work',
    coordinatorHandle: 'term_fleet_dead',
    coordinatorPaneKey: null
  })
}

function chatRun(chatSessionId = CHAT) {
  return db.createRun({
    objective: 'fleet chat',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: chatSessionId
  })
}

describe('repointing a stale bot Run', () => {
  it('moves an open request from a lost terminal to the bot’s current chat Run', () => {
    db = new OrchestrationDb(':memory:')
    const stale = deadTerminalRun()
    const current = chatRun()
    const sent = handoff(stale.id)
    if (sent.kind !== 'sent') {
      throw new Error('request was not stored')
    }

    expect(
      repointStaleBotRunMail(db, stale.id, {
        botChatSessionId: () => CHAT,
        isTerminalLive: () => false
      })
    ).toBe(current.id)

    expect(db.getMessageById(sent.message.id)).toMatchObject({
      to_handle: `run:${current.id}`,
      read: 0,
      delivered_at: null
    })
  })

  it('leaves a request that already has an outcome where it is', () => {
    db = new OrchestrationDb(':memory:')
    const stale = deadTerminalRun()
    chatRun()
    const sent = handoff(stale.id)
    if (sent.kind !== 'sent') {
      throw new Error('request was not stored')
    }
    db.recordBotRequestOutcome(sent.message.id, 'answered')

    expect(
      repointStaleBotRunMail(db, stale.id, {
        botChatSessionId: () => CHAT,
        isTerminalLive: () => false
      })
    ).toBeNull()
    expect(db.getMessageById(sent.message.id)?.to_handle).toBe(`run:${stale.id}`)
  })

  it('does not take mail from a terminal this runtime still holds', () => {
    db = new OrchestrationDb(':memory:')
    const stale = deadTerminalRun()
    chatRun()
    handoff(stale.id)

    expect(
      repointStaleBotRunMail(db, stale.id, {
        botChatSessionId: () => CHAT,
        isTerminalLive: () => true
      })
    ).toBeNull()
  })

  it('does not revive a retired Run that has no coordinator binding', () => {
    db = new OrchestrationDb(':memory:')
    const retired = db.createRun({
      objective: 'fleet work',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    chatRun()
    handoff(retired.id)

    expect(
      repointStaleBotRunMail(db, retired.id, {
        botChatSessionId: () => CHAT,
        isTerminalLive: () => false
      })
    ).toBeNull()
  })
})
