import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type * as WorkerObservationModule from '../../rpc/methods/orchestration/worker/observation/worker-observation'
import { OrchestrationDb } from '../db/orchestration-db'
import { createRootDispatch } from '../db/root-dispatch-test-fixture'
import { showFederatedWorker } from './federated-worker-show'

vi.mock('./pinned-federated-server', () => ({
  resolvePinnedFederatedServer: async () => ({
    environmentId: 'env_box',
    name: 'Box',
    pairingRevision: 1
  })
}))

vi.mock(
  '../../rpc/methods/orchestration/worker/observation/worker-observation',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorkerObservationModule>()
    return {
      ...actual,
      callFederatedWorkerShow: async () => ({
        runtimeEpoch: 'epoch_box',
        attachment: {
          state: 'start_unknown',
          stage: 'worktree_created',
          last_error: 'The attach driver died mid-setup.',
          worktree_id: 'wt_1',
          terminal_handle: null,
          setup_state: 'created',
          effects: [],
          residualResources: []
        },
        terminal: null,
        observation: {
          status: 'unverifiable',
          exactWorker: false,
          reason: 'The box did not answer.'
        }
      })
    }
  }
)

const open: OrchestrationDb[] = []

afterEach(() => {
  open.splice(0).forEach((db) => db.close())
})

describe('worker-show of a remote worker', () => {
  it("shows this Orca's record and the peer attachment's state and stage side by side", async () => {
    const db = new OrchestrationDb(':memory:')
    open.push(db)
    const run = db.createRun({
      objective: 'o',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    db.createTask({ id: 'task_fed', spec: 'work', runId: run.id })
    const dispatch = createRootDispatch(db, 'task_fed', 'term_box')
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, stage) VALUES (?, 'starting', 'accepted')`
      )
      .run(dispatch.id)
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (
           dispatch_id, environment_id, environment_name, peer_fingerprint
         ) VALUES (?, 'env_box', 'Box', 'fp_box')`
      )
      .run(dispatch.id)

    const result = await showFederatedWorker({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub implements only what this projection calls on a runtime.
      runtime: {
        ensureOrchestrationFederationRelay: () => undefined,
        syncOrchestrationFederatedDispatchAfterCurrent: async () => undefined,
        getOrchestrationFleetAgentStatusSnapshot: () => new Map()
      } as unknown as OrcaRuntimeService,
      db,
      dispatchId: dispatch.id,
      dispatch,
      federated: db.getFederatedDispatch(dispatch.id)!
    })

    expect(result.worker).toMatchObject({ state: 'start_unknown', stage: 'worktree_created' })
    expect(result.remoteAttachment).toEqual({
      state: 'start_unknown',
      stage: 'worktree_created',
      lastError: 'The attach driver died mid-setup.'
    })
  })
})
