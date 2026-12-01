import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { remoteWorkerShow } from '../../federation/remote-owned/remote-owned-reads'
import { getRemoteDispatch } from './remote-dispatch-records'
import { importRemoteOwnedItem } from './remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from './remote-placements'
import { openRemoteRunLink, remoteServerPin, type RemoteRunLinkRow } from './remote-run-links'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const TASK = 'task_0123456789ab'
const KEY = 'start-key'
const PEER_RUN = 'run_peer00000001'
const CURRENT = 'ctx_current00001'
const STALE = 'ctx_stale000001'

describe('a result the paired server sent that this Orca cannot apply', () => {
  let home: OrchestrationDb
  let link: RemoteRunLinkRow

  beforeEach(() => {
    home = new OrchestrationDb(':memory:')
    const homeRun = home.createRun({
      objective: 'work',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    link = openRemoteRunLink(home, homeRun.id, SERVER)
    reserveRemotePlacement(home, {
      link,
      taskId: TASK,
      requestKey: KEY,
      create: { spec: 'work' },
      creator: { kind: 'system' }
    })
    recordRemoteStart(home, {
      conversationId: link.conversation_id,
      taskId: TASK,
      dispatchId: CURRENT,
      requestKey: KEY,
      peerRunId: PEER_RUN
    })
    // A second known Dispatch for the Task, recorded before the current one: its result is stale.
    home.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state
         ) VALUES (?, ?, ?, ?, ?, 'dispatched', 'ready')`
      )
      .run(STALE, link.conversation_id, link.run_id, SERVER.environmentId, TASK)
  })

  afterEach(() => {
    home.close()
  })

  function importStaleFailure(): void {
    importRemoteOwnedItem(home, remoteServerPin(SERVER), {
      conversationId: link.conversation_id,
      sequence: 1,
      messageId: 'state_1',
      kind: 'worker_state',
      payload: JSON.stringify({
        v: 1,
        id: 'state_1',
        homeRunId: link.run_id,
        peerRunId: PEER_RUN,
        dispatch: {
          id: STALE,
          taskId: TASK,
          status: 'failed',
          workerState: 'failed',
          lastFailure: 'boom',
          agent: 'codex',
          worktreeId: null,
          creatorDispatchId: null,
          followUpOf: null
        },
        task: { status: 'failed', result: 'boom' },
        correctedUnobservedPrompt: false,
        removed: null
      })
    })
  }

  it('writes the refusal where worker-show reports it instead of dropping it', async () => {
    importStaleFailure()

    const record = getRemoteDispatch(home, STALE)!
    expect(record.settlement_error).toContain('not the current dispatch')
    expect(home.getTask(TASK)?.status).toBe('dispatched')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-show reads only the record and the server's name.
    const runtime = {
      getOrchestrationDb: () => home,
      resolveOrchestrationWorkerServer: async () => SERVER,
      getPeerServerAnswerStatus: () => undefined
    } as Parameters<typeof remoteWorkerShow>[0]
    const shown = await remoteWorkerShow(runtime, record)
    expect(shown.worker.settlementError).toContain('not the current dispatch')
    expect(shown.observation.reason).toContain('could not apply the server')
  })
})
