import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { ProviderDriverKind } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useEnvironmentServerConfig } from "../../state/entities";
import {
  cloudDriverForLocalDriverKind,
  isProviderCloudProvider,
  pullRequestUrlForBranch,
  type CloudProviderDriverKind,
} from "../../lib/providerCloud";
import { threadHandoffEnvironment } from "../../state/threadHandoff";
import { useAtomCommand } from "../../state/use-atom-command";

export type ProviderCloudAction = "move" | "bringBack" | "markDone";

/**
 * Move to cloud, Bring back, Refresh / Mark done and the cloud branch's PR url for one thread,
 * as web's GitActionsControl wires them from the shared client-runtime commands.
 */
export function useProviderCloudActions(thread: EnvironmentThreadShell | null) {
  const gt = useGT();
  const m = useMessages();
  const config = useEnvironmentServerConfig(thread?.environmentId ?? null);
  const moveToCloud = useAtomCommand(threadHandoffEnvironment.moveToCloud, {
    reportFailure: false,
  });
  const bringBack = useAtomCommand(threadHandoffEnvironment.bringBackFromCloud, {
    reportFailure: false,
  });
  const markDone = useAtomCommand(threadHandoffEnvironment.markCloudDone, {
    reportFailure: false,
  });
  const canMove = useAtomValue(
    threadHandoffEnvironment.moveToCloud.permissionAtom(thread?.environmentId ?? null),
  );
  const canBringBack = useAtomValue(
    threadHandoffEnvironment.bringBackFromCloud.permissionAtom(thread?.environmentId ?? null),
  );
  const canMarkDone = useAtomValue(
    threadHandoffEnvironment.markCloudDone.permissionAtom(thread?.environmentId ?? null),
  );
  const [pending, setPending] = useState<ProviderCloudAction | null>(null);

  const providerCloud = thread?.providerCloud;
  const currentDriver = config?.providers.find(
    (provider) => provider.instanceId === thread?.modelSelection.instanceId,
  )?.driver;
  const moveDriver: CloudProviderDriverKind | undefined =
    providerCloud === undefined
      ? (() => {
          const cloudDriver = cloudDriverForLocalDriverKind(currentDriver);
          if (cloudDriver === undefined) return undefined;
          const offered = config?.providers.some(
            (provider) =>
              provider.driver === cloudDriver &&
              provider.enabled &&
              isProviderCloudProvider(provider),
          );
          return offered === true ? cloudDriver : undefined;
        })()
      : undefined;
  const prUrl =
    providerCloud === undefined
      ? null
      : pullRequestUrlForBranch(providerCloud.remoteUrl, providerCloud.branch);

  const run = useCallback(
    (action: ProviderCloudAction) => {
      if (thread === null || pending !== null) return;
      setPending(action);
      const command =
        action === "move" ? moveToCloud : action === "bringBack" ? bringBack : markDone;
      void command({
        environmentId: thread.environmentId,
        input: {
          threadId: thread.id,
          ...(action === "move" && moveDriver !== undefined
            ? { providerDriver: ProviderDriverKind.make(moveDriver) }
            : {}),
        },
      })
        .then((result) => {
          if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
          const error = squashAtomCommandFailure(result);
          Dialog.alert(
            action === "move"
              ? gt`Could not move to the cloud`
              : action === "bringBack"
                ? gt`Could not bring this thread back`
                : gt`Could not mark this cloud turn done`,
            errorDisplayMessage(error, m) ?? gt`An error occurred.`,
          );
        })
        .finally(() => setPending(null));
    },
    [bringBack, gt, m, markDone, moveDriver, moveToCloud, pending, thread],
  );

  return { providerCloud, moveDriver, prUrl, canMove, canBringBack, canMarkDone, pending, run };
}
