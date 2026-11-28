import { wireManagedServerForgetLocal } from '../../runtime/rpc/methods/managed-servers-local'
import { forgetManagedOrcadEnvironment } from '../../managed-server/lifecycle/orcad-runtime-decommission'
import { retireRemovedRuntimeEnvironment } from '../../ipc/runtime-environments/catalog/runtime-environment-removal-cleanup'
import { releaseUnlinkedHostTransport } from '../../ipc/ssh/ssh-session-teardown'
import { invalidateRuntimeEnvironmentTransport } from '../../ipc/runtime-environments/runtime-environments'
import type { Store } from '../../persistence/loading-store/store'

// The forget half of Settings' Forget… for headless serve, which registers no managed-server actions.
export function wireHeadlessServeForgetLocal(store: Store, userDataPath: () => string): void {
  wireManagedServerForgetLocal(async (selector) =>
    forgetManagedOrcadEnvironment(
      userDataPath(),
      { selector },
      {
        isActiveEnvironment: (environmentId) =>
          store.getSettings().activeRuntimeEnvironmentId === environmentId,
        retireLocalState: (environmentId) =>
          retireRemovedRuntimeEnvironment(
            environmentId,
            invalidateRuntimeEnvironmentTransport,
            store,
            userDataPath()
          ),
        releaseHostTransport: releaseUnlinkedHostTransport
      }
    )
  )
}
