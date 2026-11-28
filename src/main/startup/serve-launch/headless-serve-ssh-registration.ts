import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { registerSshHandlers } from '../../ipc/ssh/ssh'
import { app } from 'electron'
import { mainProcessState as state } from '../main-process-state'
import { wireHeadlessServeForgetLocal } from './headless-serve-forget-wiring'

/** Register SSH before any window so headless serve can list/connect targets (#25886, #8489); later window registration is idempotent. */
export async function registerHeadlessServeSshHandlers(
  store: Store,
  runtime: OrcaRuntimeService
): Promise<void> {
  await registerSshHandlers(store, () => state.mainWindow ?? null, runtime)
  // Same before-bind spot: a client arriving during startup must not meet an unwired forget.
  wireHeadlessServeForgetLocal(store, () => app.getPath('userData'))
}
