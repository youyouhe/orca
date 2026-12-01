import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'

function runtimeWithDb(db: OrchestrationDb): OrcaRuntimeService {
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getWorkspaceSession: () => getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: () => ['local'],
      onWorkspaceSessionWritten: () => () => {}
    })
  )
  runtime.setOrchestrationDb(db)
  return runtime
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('re-runs restored mail repoints when a chat host installs after the database opened', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  // No host at database open: this is the serve-restart window the first repoint can see.
  setStructuredAgentSessionHost(null)
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'Coordinate',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    db.insertMessage({
      runId: run.id,
      from: 'worker',
      to: `run:${run.id}`,
      subject: 'owed across a restart'
    })
    const scans = vi.spyOn(db, 'getUndeliveredUnreadMailboxHandles')
    const runtime = runtimeWithDb(db)
    expect(scans).toHaveBeenCalledTimes(1)

    // The first repoint lands while no host can read the chats it needs.
    await vi.advanceTimersByTimeAsync(2_000)
    const deliver = vi.spyOn(runtime, 'deliverPendingMessagesForHandle')
    deliver.mockClear()

    // Installing the host must look at the parked mail again instead of waiting for a new edge.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the change edge is the whole host contract this test reads; no member is touched.
    setStructuredAgentSessionHost({} as never)
    expect(scans).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(deliver.mock.calls.map(([handle]) => handle)).toContain(`run:${run.id}`)
  } finally {
    db.close()
  }
})
