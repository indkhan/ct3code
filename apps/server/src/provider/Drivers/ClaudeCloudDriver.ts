import { defaultInstanceIdForDriver } from "@t3tools/contracts/providerInstance";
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

import type { ClaudeCloudAdapterV2DriverEnv } from "../../orchestration-v2/Adapters/ClaudeCloudAdapterV2.ts";
import {
  CLAUDE_CLOUD_DRIVER_KIND,
  CLAUDE_CLOUD_PARENT_DRIVER,
  ClaudeCloudProviderCapabilitiesV2,
  filterClaudeCloudModels,
} from "../../orchestration-v2/Adapters/cloudShared.ts";
import { ProviderDriverError } from "../Errors.ts";
import {
  checkClaudeProviderStatus,
  makePendingClaudeProvider,
  probeClaudeCapabilities,
} from "../ClaudeProvider.ts";
import { resolveClaudeModelCatalog } from "../ClaudeModelCatalog.ts";
import { readProviderStatusCache, resolveProviderStatusCachePath } from "../providerStatusCache.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import {
  makeLazyProviderAdapter,
  makeLazyProviderTextGeneration,
} from "@t3tools/provider-core/server/lazyAdapter";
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
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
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
    const serverConfig = yield* ServerConfig.ServerConfig;
    const currentCatalog = modelCatalog
      .current(CLAUDE_CLOUD_PARENT_DRIVER)
      .pipe(Effect.map(resolveClaudeModelCatalog));
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const { stateDir } = serverConfig;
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

    const stampIdentity = (snapshot: ServerProviderDraft): ServerProvider => {
      const { usageLimits: _usageLimits, ...rest } = withInstanceIdentity({
        instanceId,
        driverKind: CLAUDE_CLOUD_DRIVER_KIND,
        displayName: displayName ?? "Claude Code cloud",
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      })(snapshot);
      return {
        ...rest,
        // `claude --cloud` takes a model and an effort level; the other local options do nothing there.
        models: filterClaudeCloudModels(snapshot.models),
        executionLocation: "provider-cloud",
        parentDriver: CLAUDE_CLOUD_PARENT_DRIVER,
        setup: { canAuthenticate: false, canInstall: false },
      };
    };

    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: CLAUDE_CLOUD_DRIVER_KIND,
      getCapabilities: () => Effect.succeed(ClaudeCloudProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      loadModule: () => import("../../orchestration-v2/Adapters/ClaudeCloudAdapterV2.ts"),
      create: ({ createClaudeCloudAdapterV2 }) =>
        createClaudeCloudAdapterV2({
          instanceId,
          displayName,
          accentColor,
          environment,
          enabled,
          config,
        }),
    });

    const binary = effectiveConfig.binaryPath.trim();
    const usesInheritedParentConfig =
      (binary.length === 0 || binary === "claude") &&
      effectiveConfig.homePath.trim().length === 0 &&
      environment.length === 0;

    // Default cloud children mirror their local parent's live probe via ProviderRegistry, so
    // skip spawning a duplicate Claude CLI / SDK probe unless custom binary/env is configured.
    const checkProvider = usesInheritedParentConfig
      ? Effect.gen(function* () {
          const parentCachePath = yield* resolveProviderStatusCachePath({
            cacheDir: serverConfig.providerStatusCacheDir,
            instanceId: defaultInstanceIdForDriver(CLAUDE_CLOUD_PARENT_DRIVER),
          }).pipe(Effect.provideService(Path.Path, pathService));
          const parentCached = yield* readProviderStatusCache(parentCachePath).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
          );
          if (parentCached !== undefined && parentCached.driver === CLAUDE_CLOUD_PARENT_DRIVER) {
            return stampIdentity({
              ...parentCached,
              enabled,
            });
          }
          const catalog = yield* currentCatalog;
          return stampIdentity(yield* makePendingClaudeProvider(effectiveConfig, catalog));
        })
      : modelCatalog.refreshInBackground.pipe(
          Effect.andThen(
            currentCatalog.pipe(
              Effect.flatMap((catalog) =>
                checkClaudeProviderStatus(
                  effectiveConfig,
                  () =>
                    probeClaudeCapabilities(effectiveConfig, processEnv, stateDir).pipe(
                      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                      Effect.provideService(FileSystem.FileSystem, fileSystem),
                      Effect.provideService(Path.Path, pathService),
                    ),
                  processEnv,
                  stateDir,
                  catalog,
                ).pipe(
                  Effect.provideService(Scope.Scope, providerScope),
                  Effect.map(stampIdentity),
                ),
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
      // Parent ClaudeDriver owns periodic health refreshes and mirrors them via ProviderRegistry.
      refreshOnInterval: false,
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

    const textGeneration = yield* makeLazyProviderTextGeneration({
      driver: CLAUDE_CLOUD_DRIVER_KIND,
      load: Effect.promise(() => import("../../textGeneration/ClaudeTextGeneration.ts")).pipe(
        Effect.flatMap(({ makeClaudeTextGeneration }) =>
          makeClaudeTextGeneration(effectiveConfig, processEnv, currentCatalog),
        ),
      ),
    });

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
