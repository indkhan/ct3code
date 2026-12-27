import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  canonicalModelPreferencesInstanceId,
  cloudDriverForLocalDriver,
} from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection, normalizeSelectionOptions } from "@t3tools/shared/model";
import { useMessages } from "gt-react";
import type { Dispatch } from "react";
import type { ComposerThreadTarget, DraftSessionState } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";
import { resolveCounterpartInstanceIdForEnvMode } from "../../providerInstances";
import type { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import { type SetStateAction } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toastManager } from "../ui/toast";
import { resolveAppModelSelectionForInstance } from "../../modelSelection";
import {
  draftModelSelectionApplies,
  resolveNewDraftStartFromOrigin,
  threadHasStarted,
} from "../../lib/chatThreadActions";
import {
  composerTargetKey,
  type DraftThreadEnvMode,
  isSameModel,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { cancelHeldComposerSend } from "./preparingComposerImages";
import {
  getStartedThreadModelChangeBlockReason,
  deriveLockedProvider,
  makeModelDisabledReason,
} from "../ChatView.logic";
interface ComposerSelectionInput {
  readonly environmentId: EnvironmentId;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly draftThread: DraftSessionState | null;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly activeRuntime: ReturnType<typeof deriveThreadStructureRuntime>;
  readonly activeProjectSettings: {
    readonly settings: { readonly newWorktreesStartFromOrigin: boolean };
  };
  readonly settings: UnifiedSettings;
  readonly providerStatuses: ReadonlyArray<ServerProvider>;
  readonly lockedProvider: ReturnType<typeof deriveLockedProvider>;
  readonly supportsProviderSwitchingViaHandoff: boolean;
  readonly multipleModelSelections: ReadonlyArray<ModelSelection> | null;
  readonly runtimeMode: RuntimeMode;
  readonly isLocalDraftThread: boolean;
  readonly canOverrideServerThreadEnvMode: boolean;
  readonly setPendingServerThreadEnvModeEntry: Dispatch<
    SetStateAction<{ readonly threadId: ThreadId; readonly mode: DraftThreadEnvMode } | null>
  >;
  readonly setPendingServerCloudProviderDriver?: Dispatch<
    SetStateAction<ProviderDriverKind | undefined>
  >;
  readonly setPendingServerThreadStartFromOriginByThreadId: Dispatch<
    SetStateAction<Record<string, boolean>>
  >;
  readonly scheduleComposerFocus: () => void;
}

export function rememberedModelOptions(instanceId: ProviderInstanceId, model: string) {
  return useComposerDraftStore.getState().stickyOptionsByModelByProvider[instanceId]?.[model];
}

/**
 * The composer's choices for the next turn: provider and model, runtime mode,
 * and where a new thread runs (local or a new worktree, from the remote's tip or not).
 */
export function useComposerSelection(input: ComposerSelectionInput) {
  const {
    environmentId,
    composerDraftTarget,
    draftThread,
    activeThread,
    activeRuntime,
    activeProjectSettings,
    settings,
    providerStatuses,
    lockedProvider,
    supportsProviderSwitchingViaHandoff,
    multipleModelSelections,
    runtimeMode,
    isLocalDraftThread,
    canOverrideServerThreadEnvMode,
    setPendingServerThreadEnvModeEntry,
    setPendingServerCloudProviderDriver,
    setPendingServerThreadStartFromOriginByThreadId,
    scheduleComposerFocus,
  } = input;
  const messages = useMessages();
  const navigate = useNavigate();
  const setStickyComposerModelSelection = useComposerDraftStore(
    (store) => store.setStickyModelSelection,
  );
  const setComposerDraftModelSelection = useComposerDraftStore((store) => store.setModelSelection);
  const setComposerDraftRuntimeMode = useComposerDraftStore((store) => store.setRuntimeMode);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const applyThreadModelPick = useApplyThreadModelPick();

  const handleRuntimeModeChange = (mode: RuntimeMode) => {
    if (mode === runtimeMode) return;
    cancelHeldComposerSend(composerTargetKey(composerDraftTarget));
    setComposerDraftRuntimeMode(composerDraftTarget, mode);
    if (isLocalDraftThread) {
      setDraftThreadContext(composerDraftTarget, { runtimeMode: mode });
    }
    scheduleComposerFocus();
  };
  const handleRuntimeModeChangeStable = useStableCallback(handleRuntimeModeChange);

  const openProviderSetup = (instanceId: ProviderInstanceId) => {
    void navigate({
      to: "/settings/providers",
      search: { environmentId, instanceId },
    });
  };
  const openProviderSetupStable = useStableCallback(openProviderSetup);

  // Keyed on the fields it reads: the thread and runtime objects change with
  // every streamed event, and a new function re-renders the whole model picker.
  const hasStartedSession = activeRuntime !== null;
  const runtimeProviderInstanceId = activeRuntime?.providerInstanceId ?? null;
  const currentModelSelection = activeThread?.modelSelection ?? null;
  const getModelDisabledReason = makeModelDisabledReason(
    currentModelSelection
      ? {
          hasStartedSession,
          supportsProviderSwitchingViaHandoff,
          currentModelSelection,
          currentProviderInstanceId: runtimeProviderInstanceId,
        }
      : null,
    messages,
  );

  const onProviderModelSelect = (
    instanceId: ProviderInstanceId,
    model: string,
    options?: { focusComposer?: boolean },
  ) => {
    if (!activeThread) return;
    cancelHeldComposerSend(composerTargetKey(composerDraftTarget));
    const entry = providerStatuses.find((snapshot) => snapshot.instanceId === instanceId);
    const resolvedDriverKind = entry?.driver ?? null;
    if (
      !supportsProviderSwitchingViaHandoff &&
      lockedProvider !== null &&
      resolvedDriverKind !== null &&
      resolvedDriverKind !== lockedProvider
    ) {
      if (options?.focusComposer !== false) scheduleComposerFocus();
      return;
    }
    if (
      !supportsProviderSwitchingViaHandoff &&
      lockedProvider !== null &&
      activeRuntime?.providerInstanceId
    ) {
      const currentEntry = providerStatuses.find(
        (snapshot) => snapshot.instanceId === activeRuntime.providerInstanceId,
      );
      if (
        currentEntry?.continuation?.groupKey &&
        entry?.continuation?.groupKey &&
        currentEntry.continuation.groupKey !== entry.continuation.groupKey
      ) {
        if (options?.focusComposer !== false) scheduleComposerFocus();
        return;
      }
    }
    // The picker lists an unavailable or hidden model only as the active selection, so re-picking keeps it.
    const resolvedModel = resolveAppModelSelectionForInstance(
      instanceId,
      settings,
      providerStatuses,
      model,
      {
        preserveUnavailableSelection: true,
        preserveHiddenSelection:
          threadHasStarted(activeThread) &&
          activeThread.modelSelection.instanceId === instanceId &&
          activeThread.modelSelection.model === model,
      },
    );
    const storedDraft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
    const draft = draftModelSelectionApplies(storedDraft, threadHasStarted(activeThread))
      ? storedDraft
      : null;
    const shownInstanceId =
      draft?.activeProvider ??
      activeRuntime?.providerInstanceId ??
      activeThread.modelSelection.instanceId;
    const shownSelection =
      draft?.modelSelectionByProvider[shownInstanceId] ?? activeThread.modelSelection;
    if (
      !resolvedModel ||
      (instanceId === shownInstanceId &&
        shownSelection.instanceId === instanceId &&
        shownSelection.model === resolvedModel)
    ) {
      // Re-picking the shown model keeps its options and saves it again if that save failed.
      if (resolvedModel && !isLocalDraftThread) applyThreadModelPick(composerDraftTarget);
      if (options?.focusComposer !== false) scheduleComposerFocus();
      return;
    }
    const stickyOptionsByProvider = useComposerDraftStore.getState().stickyOptionsByModelByProvider;
    const canonicalPreferencesId = canonicalModelPreferencesInstanceId(
      instanceId,
      entry?.driver,
      entry?.parentDriver,
    );
    const rememberedOptions =
      stickyOptionsByProvider[instanceId]?.[resolvedModel] ??
      stickyOptionsByProvider[canonicalPreferencesId]?.[resolvedModel];
    const threadSelection = activeThread.modelSelection;
    // This pick replaces the stored options, so the thread's own model carries them over.
    const pickOptions =
      rememberedOptions !== undefined && rememberedOptions.length > 0
        ? rememberedOptions
        : threadSelection.instanceId === instanceId &&
            entry !== undefined &&
            isSameModel(
              { providers: providerStatuses, selectedProvider: entry.driver, settings },
              threadSelection,
              { instanceId, model: resolvedModel },
            )
          ? threadSelection.options
          : undefined;
    const nextModelSelection = normalizeSelectionOptions(
      createModelSelection(instanceId, resolvedModel, pickOptions),
      entry?.driver,
      entry?.models.find((candidate) => candidate.slug === resolvedModel)?.capabilities,
    );
    const modelChangeBlockReason = getStartedThreadModelChangeBlockReason(
      {
        hasStartedSession: activeRuntime !== null,
        supportsProviderSwitchingViaHandoff,
        currentModelSelection: activeThread.modelSelection,
        currentProviderInstanceId: activeRuntime?.providerInstanceId ?? null,
        nextModelSelection,
      },
      messages,
    );
    if (modelChangeBlockReason) {
      toastManager.add({
        type: "warning",
        title: modelChangeBlockReason.title,
        description: modelChangeBlockReason.description,
      });
      if (options?.focusComposer !== false) scheduleComposerFocus();
      return;
    }
    setComposerDraftModelSelection(composerDraftTarget, nextModelSelection, {
      explicit: true,
      replaceOptions: true,
    });
    if (entry?.executionLocation === "provider-cloud") {
      if (isLocalDraftThread) {
        setDraftThreadContext(composerDraftTarget, { cloudProviderDriver: entry.driver });
      } else {
        setPendingServerCloudProviderDriver?.(entry.driver);
      }
    }
    setStickyComposerModelSelection(nextModelSelection);
    if (!isLocalDraftThread) applyThreadModelPick(composerDraftTarget);
    if (options?.focusComposer !== false) scheduleComposerFocus();
  };
  const onProviderModelSelectStable = useStableCallback(onProviderModelSelect);
  const carryModelAcrossEnvMode = (mode: DraftThreadEnvMode) => {
    const storedDraft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
    const activeInstanceId =
      storedDraft?.activeProvider ??
      activeRuntime?.providerInstanceId ??
      activeThread?.modelSelection.instanceId;
    if (!activeInstanceId) return undefined;
    const counterpartId = resolveCounterpartInstanceIdForEnvMode(
      activeInstanceId,
      providerStatuses,
      mode,
    );
    if (!counterpartId || counterpartId === activeInstanceId) return undefined;
    const counterpart = providerStatuses.find(
      (provider) => provider.instanceId === counterpartId && provider.enabled,
    );
    if (!counterpart) return undefined;
    const sourceSelection =
      storedDraft?.modelSelectionByProvider[activeInstanceId] ??
      (activeThread?.modelSelection.instanceId === activeInstanceId
        ? activeThread.modelSelection
        : undefined);
    if (sourceSelection) {
      const resolvedModel = resolveAppModelSelectionForInstance(
        counterpartId,
        settings,
        providerStatuses,
        sourceSelection.model,
        { preserveUnavailableSelection: true },
      );
      if (resolvedModel) {
        const carried = normalizeSelectionOptions(
          createModelSelection(counterpartId, resolvedModel, sourceSelection.options),
          counterpart.driver,
          counterpart.models.find((candidate) => candidate.slug === resolvedModel)?.capabilities,
        );
        setComposerDraftModelSelection(composerDraftTarget, carried, {
          explicit: storedDraft?.modelSelectionExplicit === true,
          replaceOptions: true,
        });
      }
    }
    return counterpart.executionLocation === "provider-cloud" ? counterpart.driver : undefined;
  };
  const onEnvModeChange = (mode: DraftThreadEnvMode) => {
    if (multipleModelSelections !== null) return;
    cancelHeldComposerSend(composerTargetKey(composerDraftTarget));
    const carriedCloudDriver = carryModelAcrossEnvMode(mode);
    const enabledCloudProviders = providerStatuses.filter(
      (provider) => provider.executionLocation === "provider-cloud" && provider.enabled,
    );
    const preferredCloudDriver = (() => {
      if (mode !== "cloud") return undefined;
      if (carriedCloudDriver !== undefined) return carriedCloudDriver;
      const currentInstanceId =
        useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.activeProvider ??
        activeThread?.modelSelection.instanceId;
      const currentDriver = providerStatuses.find(
        (provider) => provider.instanceId === currentInstanceId,
      )?.driver;
      const mappedFromCurrent = cloudDriverForLocalDriver(currentDriver);
      if (
        mappedFromCurrent !== undefined &&
        enabledCloudProviders.some((provider) => provider.driver === mappedFromCurrent)
      ) {
        return mappedFromCurrent;
      }
      if (
        draftThread?.cloudProviderDriver !== undefined &&
        enabledCloudProviders.some(
          (provider) => provider.driver === draftThread.cloudProviderDriver,
        )
      ) {
        return draftThread.cloudProviderDriver;
      }
      return enabledCloudProviders[0]?.driver;
    })();
    if (canOverrideServerThreadEnvMode) {
      if (activeThread) setPendingServerThreadEnvModeEntry({ threadId: activeThread.id, mode });
      if (preferredCloudDriver !== undefined) {
        setPendingServerCloudProviderDriver?.(preferredCloudDriver);
      }
      scheduleComposerFocus();
      return;
    }
    if (isLocalDraftThread) {
      setDraftThreadContext(composerDraftTarget, {
        envMode: mode,
        ...(preferredCloudDriver !== undefined
          ? { cloudProviderDriver: preferredCloudDriver }
          : {}),
        workspaceExplicit: true,
        startFromOrigin: resolveNewDraftStartFromOrigin({
          envMode: mode,
          newWorktreesStartFromOrigin: activeProjectSettings.settings.newWorktreesStartFromOrigin,
        }),
        ...(mode === "worktree" && draftThread?.worktreePath ? { worktreePath: null } : {}),
      });
    }
    scheduleComposerFocus();
  };
  const onEnvModeChangeStable = useStableCallback(onEnvModeChange);

  // Reads only the id: the shell changes on every streamed event, and a new handler
  // re-renders the branch toolbar and thread details panel with it.
  const activeThreadId = activeThread?.id;
  const onStartFromOriginChange = (nextStartFromOrigin: boolean) => {
    cancelHeldComposerSend(composerTargetKey(composerDraftTarget));
    if (canOverrideServerThreadEnvMode && activeThreadId !== undefined) {
      setPendingServerThreadStartFromOriginByThreadId((current) =>
        current[activeThreadId] === nextStartFromOrigin
          ? current
          : { ...current, [activeThreadId]: nextStartFromOrigin },
      );
      return;
    }
    if (isLocalDraftThread) {
      setDraftThreadContext(composerDraftTarget, {
        startFromOrigin: nextStartFromOrigin,
        workspaceExplicit: true,
      });
    }
  };
  return {
    getModelDisabledReason,
    handleRuntimeModeChangeStable,
    onEnvModeChangeStable,
    onProviderModelSelectStable,
    onStartFromOriginChange,
    openProviderSetupStable,
  };
}
