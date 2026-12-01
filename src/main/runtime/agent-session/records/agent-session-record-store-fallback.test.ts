// @orca-isolated-worker -- the shared record-store slot owns a real SQL worker bundle.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { AgentSessionReserveRequest } from '../ownership/agent-session-reservation-admission'
import { openTestAgentSessionRecordStoreSlot } from './agent-session-record-store-test-harness'
import { retireAgentSessionRecordStore } from './agent-session-record-store-slot'

const NOW = 1_800_000_000_000

function reserveRequest(): AgentSessionReserveRequest {
  return {
    sessionId: 'session-alpha',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' },
    expectedFence: null,
    spawnToken: 'spawn-a',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'no answer' },
    operation: {
      callerKey: 'client-1',
      operationId: `${NOW}-00000000000000000000000000000001`,
      fingerprint: 'fp-1'
    },
    now: NOW
  }
}

let directory: string | null = null

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await retireAgentSessionRecordStore(async (opened) => opened?.journalDatabase.close())
  if (directory) {
    await rm(directory, { recursive: true, force: true })
    directory = null
  }
})

it('reads the already-open record store while no chat host is installed', async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-record-store-fallback-'))
  const { store } = await openTestAgentSessionRecordStoreSlot({
    stateDirectory: directory,
    hostId: 'local',
    legacySessionTabIds: [],
    logger: createStructuredAgentSessionLogger()
  })
  await store.reserveOwner(reserveRequest())
  // Startup admission opens the store well before the chat host installs.
  setStructuredAgentSessionHost(null)

  const records = readAgentSessionRecordStore()
  expect(records?.getRecord('session-alpha')).not.toBeNull()
  // Unverifiable here is what silently parks structured mail.
  expect(resolveLineageRunningSession(records, 'session-alpha').kind).toBe('here')
})
