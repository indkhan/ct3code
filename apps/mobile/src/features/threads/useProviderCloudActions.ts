import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  cloudMoveDriverForThread,
  cloudThreadCanComeBack,
  pullRequestUrlForBranch,
  type ThreadCloudAction,
} from "@t3tools/client-runtime/state/provider-cloud";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { useEnvironmentServerConfig } from "../../state/entities";
import { pendingCloudActionsAtom, runThreadCloudAction } from "../../state/threadCloud";
import { threadHandoffEnvironment } from "../../state/threadHandoff";

/** Continue in cloud, Bring back, Refresh / Mark done and the cloud branch's PR url for a thread. */
export function useProviderCloudActions(thread: EnvironmentThreadShell | null) {
  const config = useEnvironmentServerConfig(thread?.environmentId ?? null);
  const environmentId = thread?.environmentId ?? null;
  const canMove = useAtomValue(threadHandoffEnvironment.moveToCloud.permissionAtom(environmentId));
  const canBringBack = useAtomValue(
    threadHandoffEnvironment.bringBackFromCloud.permissionAtom(environmentId),
  );
  const canMarkDone = useAtomValue(
    threadHandoffEnvironment.markCloudDone.permissionAtom(environmentId),
  );
  const pending = useAtomValue(pendingCloudActionsAtom, (actions) =>
    thread === null
      ? undefined
      : actions.get(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
  );
  const providerCloud = thread?.providerCloud;
  return {
    providerCloud,
    moveDriver:
      thread === null ? undefined : cloudMoveDriverForThread(thread, config?.providers ?? []),
    prUrl:
      providerCloud === undefined
        ? null
        : pullRequestUrlForBranch(providerCloud.remoteUrl, providerCloud.branch),
    canMove,
    canBringBack: canBringBack && thread !== null && cloudThreadCanComeBack(thread),
    canMarkDone,
    pending,
    run: (action: ThreadCloudAction) => {
      if (thread !== null) void runThreadCloudAction(thread, action);
    },
  };
}
