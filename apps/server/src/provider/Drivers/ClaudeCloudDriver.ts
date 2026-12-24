import type { ServerProvider } from "@t3tools/contracts/server";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  CLAUDE_CLOUD_DRIVER_KIND,
  CLAUDE_CLOUD_PARENT_DRIVER,
  createClaudeCloudAdapterV2,
  type ClaudeCloudAdapterV2DriverEnv,
} from "../../orchestration-v2/Adapters/ClaudeCloudAdapterV2.ts";
import { ProviderDriverError } from "../Errors.ts";
import {
  checkClaudeProviderStatus,
  makePendingClaudeProvider,
  probeClaudeCapabilities,
} from "../ClaudeProvider.ts";
import { CLAUDE_EFFORT_LEVELS, resolveClaudeModelCatalog } from "../ClaudeModelCatalog.ts";
import { makeClaudeTextGeneration } from "../../textGeneration/ClaudeTextGeneration.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import * as ServerConfig from "../../config.ts";
import { mergeClaudeProcessEnvironment } from "./ClaudeHome.ts";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";

const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

export type ClaudeCloudDriverEnv =
  | ClaudeCloudAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ServerConfig.ServerConfig;

/**
 * Claude Code cloud as a hidden child of the local Claude driver: it reuses the local CLI
 * binary, claude.ai sign-in and model catalog, and stays out of Settings.
 */
export const ClaudeCloudDriver: ProviderDriver<ClaudeSettings, ClaudeCloudDriverEnv> = {
  driverKind: CLAUDE_CLOUD_DRIVER_KIND,
  metadata: {
    displayName: "Claude Code cloud",
    supportsMultipleInstances: false,
  },
  configSchema: ClaudeSettings,
  defaultConfig: (): ClaudeSettings => decodeClaudeSettings({}),
  create: Effect.fn("ClaudeCloudDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const providerScope = yield* Scope.Scope;
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const currentCatalog = modelCatalog
      .current(CLAUDE_CLOUD_PARENT_DRIVER)
      .pipe(Effect.map(resolveClaudeModelCatalog));
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const processEnv = yield* mergeClaudeProcessEnvironment(
      { ...config, enabled },
      environment,
      process.env,
    );
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: CLAUDE_CLOUD_DRIVER_KIND,
      instanceId,
    });
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, homeDirectory),
    } satisfies ClaudeSettings;

    const stampIdentity = (snapshot: ServerProviderDraft): ServerProvider => ({
      ...withInstanceIdentity({
        instanceId,
        driverKind: CLAUDE_CLOUD_DRIVER_KIND,
        displayName: displayName ?? "Claude Code cloud",
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      })(snapshot),
      // `claude --cloud` takes a model and an effort level; the other local options do nothing there.
      models: snapshot.models.map((model) => ({
        ...model,
        capabilities: createModelCapabilities({
          optionDescriptors: (model.capabilities?.optionDescriptors ?? []).flatMap((descriptor) =>
            descriptor.id === "effort" && descriptor.type === "select"
              ? [
                  {
                    ...descriptor,
                    options: descriptor.options.filter(
                      (option) =>
                        option.id === "default" ||
                        CLAUDE_EFFORT_LEVELS.some((level) => level === option.id),
                    ),
                  },
                ]
              : [],
          ),
        }),
      })),
      executionLocation: "provider-cloud",
      parentDriver: CLAUDE_CLOUD_PARENT_DRIVER,
      setup: { canAuthenticate: false, canInstall: false },
    });

    const orchestrationAdapter = yield* createClaudeCloudAdapterV2({
      instanceId,
      displayName,
      accentColor,
      environment,
      enabled,
      config,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            instanceId,
            detail: "Failed to build Claude cloud orchestration adapter.",
            cause,
          }),
      ),
    );

    const checkProvider = modelCatalog.refreshInBackground.pipe(
      Effect.andThen(
        currentCatalog.pipe(
          Effect.flatMap((catalog) =>
            checkClaudeProviderStatus(
              effectiveConfig,
              // Same sign-in probe as the local Claude driver; without it auth never verifies.
              () =>
                probeClaudeCapabilities(effectiveConfig, processEnv, stateDir).pipe(
                  Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, pathService),
                ),
              processEnv,
              stateDir,
              catalog,
            ).pipe(Effect.provideService(Scope.Scope, providerScope), Effect.map(stampIdentity)),
          ),
        ),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<ClaudeSettings>>({
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: CLAUDE_CLOUD_DRIVER_KIND,
            packageName: "@anthropic-ai/claude-code",
          }),
        ),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        currentCatalog.pipe(
          Effect.flatMap((catalog) => makePendingClaudeProvider(settings.provider, catalog)),
          Effect.map(stampIdentity),
        ),
      checkProvider,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: CLAUDE_CLOUD_DRIVER_KIND,
            instanceId,
            detail: "Failed to build Claude cloud snapshot.",
            cause,
          }),
      ),
    );

    const textGeneration = yield* makeClaudeTextGeneration(
      effectiveConfig,
      processEnv,
      currentCatalog,
    );

    return {
      instanceId,
      driverKind: CLAUDE_CLOUD_DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration,
    };
  }),
};
