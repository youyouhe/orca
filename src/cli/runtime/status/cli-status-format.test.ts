import { describe, expect, it } from 'vitest'
import type { CliStatusResult } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { formatCliStatus } from './cli-status-format'

const status = (botMailPending?: { bots: number; messages: number }): CliStatusResult => ({
  app: { running: true, pid: 1 },
  runtime: { state: 'ready', reachable: true, runtimeId: 'runtime_1' },
  graph: { state: 'ready' },
  ...(botMailPending ? { botMailPending } : {})
})

describe('orca status bot mail', () => {
  it('summarizes bots whose chats still hold queued mail', () => {
    expect(formatCliStatus(status({ bots: 2, messages: 5 }))).toContain(
      'botMailPending: 2 bot(s), 5 message(s)'
    )
  })

  it('shows no bot mail line when nothing is queued', () => {
    expect(formatCliStatus(status())).not.toContain('botMailPending')
  })
})
