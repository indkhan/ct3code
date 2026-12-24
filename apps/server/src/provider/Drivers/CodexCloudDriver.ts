import { CodexSettings } from "@t3tools/contracts/settings";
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
  CODEX_CLOUD_DRIVER_KIND,
  CODEX_CLOUD_PARENT_DRIVER,
  createCodexCloudAdapterV2,
  type CodexCloudAdapterV2DriverEnv,
} from "../../orchestration-v2/Adapters/CodexCloudAdapterV2.ts";
import { ProviderDriverError } from "../Errors.ts";
import { checkCodexProviderStatus, makePendingCodexProvider } from "../CodexProvider.ts";
import { applyCodexModelCatalog } from "../codexModelCatalog.ts";
import { makeCodexTextGeneration } from "../../textGeneration/CodexTextGeneration.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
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
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import * as ServerConfig from "../../config.ts";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";

const decodeCodexSettings = Schema.decodeSync(CodexSettings);

export type CodexCloudDriverEnv =
  | CodexCloudAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ServerConfig.ServerConfig;

export const CodexCloudDriver: ProviderDriver<CodexSettings, CodexCloudDriverEnv> = {
  driverKind: CODEX_CLOUD_DRIVER_KIND,
  metadata: {
    displayName: "Codex cloud",
    supportsMultipleInstances: false,
  },
  configSchema: CodexSettings,
  defaultConfig: (): CodexSettings => decodeCodexSettings({}),
  create: Effect.fn("CodexCloudDriver.create")(function* ({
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
    const currentCatalog = modelCatalog.current(CODEX_CLOUD_PARENT_DRIVER);
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const processEnv = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(environment, yield* HostProcess.Environment),
    );
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: CODEX_CLOUD_DRIVER_KIND,
      instanceId,
    });
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, homeDirectory),
      homePath: expandHomePath(config.homePath, homeDirectory),
    } satisfies CodexSettings;

    const stampIdentity = (snapshot: ServerProviderDraft): ServerProvider => ({
      ...withInstanceIdentity({
        instanceId,
        driverKind: CODEX_CLOUD_DRIVER_KIND,
        displayName: displayName ?? "Codex cloud",
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      })(snapshot),
      // `codex exec --cloud` rejects every setting but the model.
      models: snapshot.models.map((model) => ({ ...model, capabilities: null })),
      executionLocation: "provider-cloud",
      parentDriver: CODEX_CLOUD_PARENT_DRIVER,
      setup: { canAuthenticate: false, canInstall: false },
    });

    const orchestrationAdapter = yield* createCodexCloudAdapterV2({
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
            driver: CODEX_CLOUD_DRIVER_KIND,
            instanceId,
            detail: "Failed to build Codex cloud orchestration adapter.",
            cause,
          }),
      ),
    );

    const checkProvider = modelCatalog.refreshInBackground.pipe(
      Effect.andThen(
        Effect.zipWith(
          checkCodexProviderStatus(effectiveConfig, undefined, processEnv).pipe(
            Effect.provideService(Scope.Scope, providerScope),
          ),
          currentCatalog,
          (draft, catalog) => stampIdentity(applyCodexModelCatalog(draft, catalog)),
        ),
      ),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<CodexSettings>>({
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: CODEX_CLOUD_DRIVER_KIND,
            packageName: "@openai/codex",
          }),
        ),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        Effect.zipWith(
          makePendingCodexProvider(settings.provider),
          currentCatalog,
          (draft, catalog) => stampIdentity(applyCodexModelCatalog(draft, catalog)),
        ),
      checkProvider,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: CODEX_CLOUD_DRIVER_KIND,
            instanceId,
            detail: "Failed to build Codex cloud snapshot.",
            cause,
          }),
      ),
    );

    const textGeneration = yield* makeCodexTextGeneration(
      effectiveConfig,
      processEnv,
      snapshot.getSnapshot,
    );

    return {
      instanceId,
      driverKind: CODEX_CLOUD_DRIVER_KIND,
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
