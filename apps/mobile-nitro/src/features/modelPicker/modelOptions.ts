import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import {
  createProviderInstanceBadgeResolver,
  type ProviderInstanceBadge,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import {
  canonicalModelPreferencesInstanceId,
  canonicalProviderDriver,
  type ModelCapabilities,
  type ProviderOptionSelection,
} from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveReportedProviderEnabled } from "@t3tools/contracts/settings";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";

import { isProviderCloudProvider } from "@t3tools/client-runtime/state/provider-cloud";

export type ModelOption = {
  readonly key: string;
  readonly label: string;
  readonly shortName: string;
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly providerIconUrl: string | null;
  readonly providerBadge: ProviderInstanceBadge | undefined;
  readonly driver: string;
  readonly isDefault: boolean;
  readonly isLegacy: boolean;
  readonly notice?: string;
  readonly supportsAudioInput?: boolean;
  readonly capabilities: ModelCapabilities | null;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly selection: ModelSelection;
};

export type ProviderGroup = {
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly providerIconUrl: string | null;
  readonly providerBadge: ProviderInstanceBadge | undefined;
  readonly driver: string;
  readonly models: ReadonlyArray<ModelOption>;
};

type Provider = ServerConfig["providers"][number];

/** A saved selection can name a model by an alias, such as Antigravity's default. */
function findSelectedModel(provider: Provider | undefined, model: string) {
  return (
    provider?.models.find((candidate) => candidate.slug === model) ??
    provider?.models.find((candidate) => candidate.aliases?.includes(model))
  );
}

/**
 * The row `selection` sits on. A saved alias sits on the catalog row of its own instance. The
 * row keeps its catalog slug, so compare with this and not with the row's selection.
 */
export function findModelOption(
  config: ServerConfig | null,
  options: ReadonlyArray<ModelOption>,
  selection: ModelSelection | null,
): ModelOption | null {
  if (!selection) return null;
  const provider = config?.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const slug = findSelectedModel(provider, selection.model)?.slug ?? selection.model;
  return (
    options.find(
      (option) =>
        option.selection.instanceId === selection.instanceId && option.selection.model === slug,
    ) ?? null
  );
}

/**
 * Which providers a picker may offer. Local and worktree composers never offer the hidden
 * provider-cloud drivers; a Cloud composer offers only the selected cloud provider's models.
 * Without a filter, an existing selection on a cloud provider keeps its cloud picker.
 */
export interface ModelOptionsEnvFilter {
  readonly workspaceMode?: "local" | "worktree" | "cloud" | undefined;
  readonly cloudProviderDriver?: string | undefined;
}

/**
 * The models a thread may switch to, as apps/mobile's buildModelOptions lists them: providers the
 * policy allows, enabled for the project, installed and signed in; hidden models left out unless
 * selected; each provider's saved order. The current selection is always listed.
 */
export function buildModelOptions(
  config: ServerConfig | null,
  current: ModelSelection | null,
  projectId: ProjectId | null,
  envFilter?: ModelOptionsEnvFilter,
): ReadonlyArray<ModelOption> {
  if (config === null) return computeModelOptions(config, current, projectId, envFilter);
  let byArguments = modelOptionsCache.get(config);
  if (!byArguments) {
    byArguments = new Map();
    modelOptionsCache.set(config, byArguments);
  }
  const key = JSON.stringify([hiddenSelection(config, current), projectId, envFilter ?? null]);
  let options = byArguments.get(key);
  if (!options) {
    options = computeModelOptions(config, current, projectId, envFilter);
    byArguments.set(key, options);
  }
  return options;
}

// A config is replaced, never changed, when the server pushes one. The composer, its menus and
// the picker each rebuild options on every render for every model offered, hundreds with some
// providers.
const modelOptionsCache = new WeakMap<ServerConfig, Map<string, ReadonlyArray<ModelOption>>>();

/** The selection changes the list only when it keeps a hidden model listed. */
function hiddenSelection(config: ServerConfig, current: ModelSelection | null) {
  const hidden = current
    ? config.settings?.providerModelPreferences?.[current.instanceId]?.hiddenModels
    : undefined;
  if (!current || !hidden?.length) return null;
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === current.instanceId,
  );
  const model = findSelectedModel(provider, current.model);
  return model && !model.isCustom && hidden.includes(model.slug)
    ? [current.instanceId, model.slug]
    : null;
}

function computeModelOptions(
  config: ServerConfig | null,
  current: ModelSelection | null,
  projectId: ProjectId | null,
  envFilter?: ModelOptionsEnvFilter,
): ReadonlyArray<ModelOption> {
  const options = new Map<string, ModelOption>();
  const currentProvider = current
    ? config?.providers.find((candidate) => candidate.instanceId === current.instanceId)
    : undefined;
  // "local" hides cloud drivers; null in Cloud mode offers all enabled cloud providers.
  const cloudFilter: string | null =
    envFilter?.workspaceMode === "cloud"
      ? null
      : envFilter !== undefined
        ? "local"
        : currentProvider !== undefined && isProviderCloudProvider(currentProvider)
          ? null
          : "local";
  const matchesCloudFilter = (provider: Provider): boolean =>
    cloudFilter === "local"
      ? !isProviderCloudProvider(provider)
      : isProviderCloudProvider(provider) &&
        (cloudFilter === null || provider.driver === cloudFilter);
  const usable = (provider: Provider) =>
    (!isProviderDriverKind(provider.driver) ||
      isManagedDriverAllowed(config?.managedPolicy, provider.driver)) &&
    (config?.settings
      ? resolveReportedProviderEnabled(config.settings, projectId, provider)
      : provider.enabled) &&
    provider.installed &&
    provider.auth.status !== "unauthenticated" &&
    !(provider.driver === "antigravity" && provider.availability === "unavailable");

  const providerBadgeFor = createProviderInstanceBadgeResolver(config);
  for (const provider of config?.providers ?? []) {
    if (!matchesCloudFilter(provider) || !usable(provider)) continue;
    const providerLabel = resolveProviderInstanceDisplayName({
      instanceId: provider.instanceId,
      driver: provider.driver,
      displayName: provider.displayName,
    });
    const providerBadge = providerBadgeFor(provider.instanceId);
    const preferencesInstanceId = canonicalModelPreferencesInstanceId(
      provider.instanceId,
      isProviderDriverKind(provider.driver) ? provider.driver : undefined,
      provider.parentDriver,
    );
    const preferences =
      config?.settings?.providerModelPreferences?.[provider.instanceId] ??
      config?.settings?.providerModelPreferences?.[preferencesInstanceId];
    const hidden = new Set(preferences?.hiddenModels ?? []);
    const order = new Map((preferences?.modelOrder ?? []).map((slug, index) => [slug, index]));
    const selectedSlug =
      current?.instanceId === provider.instanceId
        ? findSelectedModel(provider, current.model)?.slug
        : undefined;
    const models = provider.models.filter(
      (model) => model.isCustom || !hidden.has(model.slug) || model.slug === selectedSlug,
    );
    if (order.size > 0) {
      models.sort((a, b) => (order.get(a.slug) ?? Infinity) - (order.get(b.slug) ?? Infinity));
    }
    for (const model of models) {
      const key = `${provider.instanceId}:${model.slug}`;
      options.set(key, {
        key,
        label: model.name,
        shortName:
          resolveModelShortName(
            model,
            isProviderDriverKind(provider.driver) ? provider.driver : null,
          ) ?? model.name,
        providerKey: provider.instanceId,
        providerLabel,
        providerIconUrl: provider.iconUrl ?? null,
        providerBadge,
        driver: provider.driver,
        isDefault: model.isDefault === true,
        isLegacy: model.isLegacy === true,
        ...(model.notice ? { notice: model.notice } : {}),
        supportsAudioInput: model.supportsAudioInput === true,
        capabilities: model.capabilities,
        supportedRuntimeModes: provider.supportedRuntimeModes,
        selection: { instanceId: provider.instanceId, model: model.slug },
      });
    }
  }
  return [...options.values()];
}

export function groupByProvider(options: ReadonlyArray<ModelOption>): ReadonlyArray<ProviderGroup> {
  const groups = new Map<string, ProviderGroup & { models: ModelOption[] }>();
  for (const option of options) {
    const group = groups.get(option.providerKey);
    if (group) group.models.push(option);
    else
      groups.set(option.providerKey, {
        providerKey: option.providerKey,
        providerLabel: option.providerLabel,
        providerIconUrl: option.providerIconUrl,
        providerBadge: option.providerBadge,
        driver: option.driver,
        models: [option],
      });
  }
  return [...groups.values()];
}

/** The model's option descriptors (effort, fast mode, ultracode…) with the selection's values. */
export function optionDescriptors(option: ModelOption | null, selection: ModelSelection | null) {
  return option?.capabilities
    ? getProviderOptionDescriptors({ caps: option.capabilities, selections: selection?.options })
    : [];
}

/** `selection` with option `id` set to `value`, replacing any earlier value. */
export function withOption(
  selection: ModelSelection,
  id: string,
  value: ProviderOptionSelection["value"],
): ModelSelection {
  return {
    ...selection,
    options: [...(selection.options ?? []).filter((option) => option.id !== id), { id, value }],
  };
}

/**
 * apps/mobile's isModelSelectionUnavailable: the selection's provider is off for the project,
 * barred by policy, or an Antigravity model it can no longer run.
 */
export function isModelSelectionUnavailable(
  config: ServerConfig | null,
  selection: ModelSelection | null,
  projectId: ProjectId | null,
): boolean {
  if (!config || !selection) return false;
  const provider = config.providers.find(
    (candidate) => candidate.instanceId === selection.instanceId,
  );
  const projectOverride =
    projectId && config.settings
      ? config.settings.projectSettingsOverrides[projectId]?.providerInstances?.[
          selection.instanceId
        ]?.enabled
      : undefined;
  if (projectOverride === false) return true;
  if (
    provider !== undefined &&
    !(config.settings
      ? resolveReportedProviderEnabled(config.settings, projectId, provider)
      : provider.enabled)
  ) {
    return true;
  }
  const driver =
    provider?.driver ?? config.settings?.providerInstances[selection.instanceId]?.driver;
  if (
    driver !== undefined &&
    isProviderDriverKind(driver) &&
    !isManagedDriverAllowed(config.managedPolicy, driver)
  ) {
    return true;
  }
  return (
    driver !== undefined &&
    isProviderDriverKind(driver) &&
    canonicalProviderDriver(driver) === "antigravity" &&
    (!provider ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      provider.availability === "unavailable" ||
      !findSelectedModel(provider, selection.model))
  );
}
