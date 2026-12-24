import { TextGenerationError } from "@t3tools/contracts/git";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import { defaultInstanceIdForDriver } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { AntigravitySettings } from "@t3tools/contracts/settings";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { AntigravityCloudAdapterV2DriverEnv } from "../../orchestration-v2/Adapters/AntigravityCloudAdapterV2.ts";
import {
  ANTIGRAVITY_CLOUD_DRIVER_KIND,
  ANTIGRAVITY_CLOUD_PARENT_DRIVER,
  AntigravityCloudProviderCapabilitiesV2,
  filterAntigravityCloudModels,
} from "../../orchestration-v2/Adapters/cloudShared.ts";
import { makeLazyProviderAdapter } from "@t3tools/provider-core/server/lazyAdapter";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import { ProviderDriverError } from "../Errors.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import { resolveAntigravityUserHome } from "./AntigravitySkills.ts";
import { antigravityAuthLabel } from "../antigravityAuthSupport.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  buildServerProvider,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { fromRunner, type Runner } from "@t3tools/provider-core/server/textGenerationOperations";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import * as ServerConfig from "../../config.ts";
import { readProviderStatusCache, resolveProviderStatusCachePath } from "../providerStatusCache.ts";

const decodeAntigravitySettings = Schema.decodeSync(AntigravitySettings);

export type AntigravityCloudDriverEnv =
  | AntigravityCloudAdapterV2DriverEnv
  | AntigravityInstallation.AntigravityInstallation
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | ServerConfig.ServerConfig;

const FALLBACK_MODEL: ServerProviderModel = {
  slug: ANTIGRAVITY_DEFAULT_MODEL,
  name: "Antigravity default",
  isCustom: false,
  isDefault: true,
  aliases: [ANTIGRAVITY_DEFAULT_MODEL],
  supportsTextGeneration: false,
  capabilities: null,
};

/**
 * Antigravity remote as a hidden child of the local Antigravity driver: it reuses the local
 * `agy` binary lookup, Google sign-in and model catalog, and stays out of Settings.
 */
export const AntigravityCloudDriver: ProviderDriver<
  AntigravitySettings,
  AntigravityCloudDriverEnv
> = {
  driverKind: ANTIGRAVITY_CLOUD_DRIVER_KIND,
  metadata: {
    displayName: "Antigravity remote",
    supportsMultipleInstances: false,
  },
  configSchema: AntigravitySettings,
  defaultConfig: (): AntigravitySettings => decodeAntigravitySettings({}),
  create: Effect.fn("AntigravityCloudDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const installation = yield* AntigravityInstallation.AntigravityInstallation;
    const serverConfig = yield* ServerConfig.ServerConfig;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const hostEnvironment = yield* HostProcess.Environment;
    const platform = yield* HostProcess.Platform;
    const processEnv = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(environment, hostEnvironment),
    );
    const userHome = resolveAntigravityUserHome(platform, processEnv, homeDirectory);
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: ANTIGRAVITY_CLOUD_DRIVER_KIND,
      instanceId,
    });
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, homeDirectory),
    } satisfies AntigravitySettings;

    const stampIdentity = (snapshot: ServerProviderDraft): ServerProvider => ({
      ...withInstanceIdentity({
        instanceId,
        driverKind: ANTIGRAVITY_CLOUD_DRIVER_KIND,
        displayName: displayName ?? "Antigravity remote",
        accentColor,
        continuationGroupKey: continuationIdentity.continuationKey,
      })(snapshot),
      executionLocation: "provider-cloud",
      parentDriver: ANTIGRAVITY_CLOUD_PARENT_DRIVER,
      setup: { canAuthenticate: false, canInstall: false },
    });

    const cloudModels = Effect.fnUntraced(function* (): Effect.fn.Return<
      ReadonlyArray<ServerProviderModel>
    > {
      const parentCachePath = yield* resolveProviderStatusCachePath({
        cacheDir: serverConfig.providerStatusCacheDir,
        instanceId: defaultInstanceIdForDriver(ANTIGRAVITY_CLOUD_PARENT_DRIVER),
      }).pipe(Effect.provideService(Path.Path, path));
      const parentCached = yield* readProviderStatusCache(parentCachePath).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      );
      if (
        parentCached !== undefined &&
        parentCached.driver === ANTIGRAVITY_CLOUD_PARENT_DRIVER &&
        parentCached.models.length > 0
      ) {
        return filterAntigravityCloudModels(parentCached.models);
      }
      // The catalog can list names this CLI does not know, and agy then silently runs another model.
      return [FALLBACK_MODEL];
    });

    const hasSignInToken = Effect.fnUntraced(function* () {
      const tokenDir = path.join(userHome, ".gemini", "antigravity-cli");
      for (const name of ["antigravity-oauth-token", "antigravity-oauth-token-unified"]) {
        const seen = yield* fileSystem
          .exists(path.join(tokenDir, name))
          .pipe(Effect.orElseSucceed(() => false));
        if (seen) return true;
      }
      return false;
    });

    const buildDraft = Effect.fnUntraced(function* (input: {
      readonly installed: boolean;
      readonly version: string | null;
      readonly signedIn: boolean;
    }): Effect.fn.Return<ServerProviderDraft> {
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const models = yield* cloudModels();
      const draft = buildServerProvider({
        presentation: {
          displayName: "Antigravity remote",
          showInteractionModeToggle: false,
          supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
          supportsConversationRollback: false,
        },
        enabled,
        checkedAt,
        models,
        probe: {
          installed: input.installed,
          version: input.version,
          // Sign-in is only known to the remote session, so an installed CLI must stay selectable.
          status: input.installed ? "ready" : "error",
          auth: {
            status: input.signedIn ? "authenticated" : "unknown",
            type: config.authMethod,
            label: antigravityAuthLabel(config.authMethod),
          },
          ...(!input.installed
            ? {
                message:
                  "The Antigravity CLI could not be found. Install Antigravity locally, then retry.",
              }
            : input.signedIn
              ? {}
              : {
                  message:
                    "Antigravity is installed. Sign-in is checked when a remote session starts; sign in to Antigravity locally first if it asks.",
                }),
        },
      });
      return { ...draft, supportsTextGeneration: false };
    });

    // Spawn-free probe: resolving through the installation probes the PATH CLI with real
    // spawns, which must not run during background provider health checks.
    const probeInstallation = Effect.fnUntraced(function* () {
      const exists = (candidate: string) =>
        fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
      if (effectiveConfig.binaryPath.trim().length > 0) {
        const installed = yield* exists(effectiveConfig.binaryPath);
        return {
          installed,
          version: null,
          signedIn: installed && (yield* hasSignInToken()),
        };
      }
      const state = yield* installation.state;
      if (state.installedVersion !== null) {
        return {
          installed: true,
          version: state.installedVersion,
          signedIn: yield* hasSignInToken(),
        };
      }
      const pathKey = Object.keys(processEnv).findLast((key) => key.toUpperCase() === "PATH");
      const pathValue = pathKey === undefined ? undefined : processEnv[pathKey];
      const extensions =
        platform === "win32"
          ? (Object.entries(processEnv)
              .findLast(([key]) => key.toUpperCase() === "PATHEXT")?.[1]
              ?.split(";")
              .map((ext) => ext.trim().toLowerCase())
              .filter((ext) => ext.length > 0) ?? [".exe"])
          : [""];
      const cliName = "agy";
      for (const entry of (pathValue ?? "").split(platform === "win32" ? ";" : ":")) {
        if (entry.length === 0) continue;
        for (const ext of extensions) {
          if (yield* exists(path.join(entry, `${cliName}${ext}`))) {
            return { installed: true, version: null, signedIn: yield* hasSignInToken() };
          }
        }
      }
      if (
        platform === "win32" &&
        (yield* exists(path.join(userHome, ".gemini", "bin", "agy.exe")))
      ) {
        return { installed: true, version: null, signedIn: yield* hasSignInToken() };
      }
      return { installed: false, version: null, signedIn: false };
    });

    const orchestrationAdapter = yield* makeLazyProviderAdapter({
      instanceId,
      driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
      getCapabilities: () => Effect.succeed(AntigravityCloudProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
      loadModule: () => import("../../orchestration-v2/Adapters/AntigravityCloudAdapterV2.ts"),
      create: ({ createAntigravityCloudAdapterV2 }) =>
        createAntigravityCloudAdapterV2({
          instanceId,
          displayName,
          accentColor,
          environment,
          enabled,
          config,
        }),
    });

    const checkProvider = Effect.gen(function* () {
      const probe = yield* probeInstallation();
      const draft = yield* buildDraft(probe);
      return stampIdentity(draft);
    });

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<
      ProviderSnapshotSettings<AntigravitySettings>
    >({
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            packageName: null,
          }),
        ),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      refreshOnInterval: false,
      initialSnapshot: () =>
        buildDraft({ installed: false, version: null, signedIn: false }).pipe(
          Effect.map(stampIdentity),
        ),
      checkProvider,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: ANTIGRAVITY_CLOUD_DRIVER_KIND,
            instanceId,
            detail: "Failed to build Antigravity remote snapshot.",
            cause,
          }),
      ),
    );

    const runner: Runner = (request) =>
      Effect.fail(
        new TextGenerationError({
          operation: request.operation,
          detail:
            "Antigravity remote sessions cannot generate text outside the remote terminal. Use the local Antigravity provider for generated titles and messages.",
        }),
      );
    const textGeneration = fromRunner("AntigravityRemote", runner);

    return {
      instanceId,
      driverKind: ANTIGRAVITY_CLOUD_DRIVER_KIND,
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
