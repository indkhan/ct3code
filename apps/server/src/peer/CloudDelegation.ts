import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ThreadHandoffError } from "@t3tools/contracts/peerLink";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as CloudEnvRelay from "./handoff/CloudEnvRelay.ts";
import * as CloudHandoff from "./handoff/CloudHandoff.ts";

/**
 * The temporary branch a cloud child starts from, named from the delegation's stable command
 * id so a retry with the same clientRequestId snapshots onto the same branch.
 */
export function cloudBranchForCommandId(commandId: string): string {
  const short = commandId
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(-8)
    .toLowerCase();
  return `t3code/cloud/${short.length > 0 ? short : "child"}`;
}

export interface CloudChildPreparation {
  readonly branch: string;
  readonly commit: string;
  readonly remoteUrl: string | null;
  readonly envDelivery: CloudEnvRelay.CloudEnvDelivery | null;
}

/**
 * `delegate_task` to a provider cloud. The parent checkout is snapshotted and pushed exactly
 * as for a moved thread, and the project's env files ride the encrypted relay when enabled;
 * the caller then launches the child with a `provider_cloud` workspace strategy on `branch`.
 */
export class CloudDelegation extends Context.Service<
  CloudDelegation,
  {
    readonly prepareCloudChild: (input: {
      readonly cwd: string;
      readonly projectId: ProjectId;
      readonly branch: string;
    }) => Effect.Effect<CloudChildPreparation, ThreadHandoffError>;
  }
>()("t3/peer/CloudDelegation") {}

const make = Effect.gen(function* () {
  const cloudHandoff = yield* CloudHandoff.CloudHandoff;
  const envRelay = yield* CloudEnvRelay.CloudEnvRelay;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  const prepareCloudChild: CloudDelegation["Service"]["prepareCloudChild"] = Effect.fn(
    "CloudDelegation.prepareCloudChild",
  )(function* (input) {
    const { commit, remoteUrl } = yield* cloudHandoff.snapshotAndPush({
      cwd: input.cwd,
      branch: input.branch,
    });
    const forwardEnv = yield* serverSettings.getSettings.pipe(
      Effect.map(
        (settings) =>
          resolveProjectSettings(settings, input.projectId).settings.forwardEnvToProviderCloud !==
          false,
      ),
      Effect.orElseSucceed(() => true),
    );
    const envDelivery = yield* envRelay.deliver({ cwd: input.cwd, enabled: forwardEnv }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Cloud delegation could not deliver env files", {
          branch: input.branch,
          cause: String(cause),
        }).pipe(Effect.as(null)),
      ),
    );
    return { branch: input.branch, commit, remoteUrl, envDelivery };
  });

  return CloudDelegation.of({ prepareCloudChild });
});

export const layer: Layer.Layer<
  CloudDelegation,
  never,
  CloudHandoff.CloudHandoff | CloudEnvRelay.CloudEnvRelay | ServerSettings.ServerSettingsService
> = Layer.effect(CloudDelegation, make);
