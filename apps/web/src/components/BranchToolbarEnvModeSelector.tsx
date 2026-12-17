import { ComposerSelectControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { CloudIcon, FolderGit2Icon, FolderGitIcon, FolderIcon } from "lucide-react";
import { memo, type MouseEvent as ReactMouseEvent } from "react";
import { msg, T, useGT, useMessages } from "gt-react";

import type { ProviderDriverKind } from "@t3tools/contracts";

import {
  resolveCloudProviderLabel,
  resolveCurrentWorkspaceLabel,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  type EnvMode,
} from "./BranchToolbar.logic";

export interface CloudProviderOption {
  readonly driverKind: ProviderDriverKind;
  readonly label: string;
}
import { useComposerMenuProps } from "./chat/composerEventScope";
import { PreviousWorktreeItemContent } from "./PreviousWorktreeItemContent";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectValue,
} from "./ui/select";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const PREVIOUS_WORKTREE_SELECT_VALUE = "previous-worktree";

interface BranchToolbarEnvModeSelectorProps {
  forceNewWorktree?: boolean;
  envLocked: boolean;
  effectiveEnvMode: EnvMode;
  activeWorktreePath: string | null;
  onEnvModeChange: (mode: EnvMode) => void;
  previousWorktreeLabel?: string | null;
  previousWorktreeBranch?: string | null;
  onUsePreviousWorktree?: () => void;
  /** Vendor clouds offered when the mode is Cloud. */
  cloudProviderOptions?: ReadonlyArray<CloudProviderOption> | undefined;
  cloudProviderDriver?: ProviderDriverKind | undefined;
  onCloudProviderChange?: ((driverKind: ProviderDriverKind) => void) | undefined;
}

const CLOUD_PROVIDER_VALUE_PREFIX = "cloud-provider:";

export const BranchToolbarEnvModeSelector = memo(function BranchToolbarEnvModeSelector({
  forceNewWorktree = false,
  envLocked,
  effectiveEnvMode,
  activeWorktreePath,
  onEnvModeChange,
  previousWorktreeLabel,
  previousWorktreeBranch = null,
  onUsePreviousWorktree,
  cloudProviderOptions,
  cloudProviderDriver,
  onCloudProviderChange,
}: BranchToolbarEnvModeSelectorProps) {
  const gt = useGT();
  const m = useMessages();
  const composerFloatingLayerProps = useComposerMenuProps();
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "composer.workspace",
  );
  const hasCloudProviders = cloudProviderOptions !== undefined && cloudProviderOptions.length > 0;
  const showPreviousWorktree = Boolean(previousWorktreeLabel && onUsePreviousWorktree);
  const cloudProviderLabel = resolveCloudProviderLabel(
    { cloudProviderDriver, options: cloudProviderOptions },
    m,
  );
  const cloudModeLabel =
    effectiveEnvMode === "cloud" && cloudProviderLabel !== null
      ? m(msg`${{ vendor: cloudProviderLabel }} cloud`)
      : resolveEnvModeLabel("cloud", m);
  const envModeItems = [
    {
      value: "local",
      label: resolveCurrentWorkspaceLabel(activeWorktreePath, m),
    },
    { value: "worktree", label: resolveEnvModeLabel("worktree", m) },
    { value: "cloud", label: cloudModeLabel },
    ...(showPreviousWorktree && previousWorktreeLabel
      ? [{ value: PREVIOUS_WORKTREE_SELECT_VALUE, label: previousWorktreeLabel }]
      : []),
  ];

  const stopContextMenuMouseDown = (event: ReactMouseEvent) => {
    if (event.button !== 0 || event.ctrlKey) {
      event.stopPropagation();
    }
  };

  if (envLocked || forceNewWorktree) {
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 items-center gap-1.5 border border-transparent px-1.75 font-normal text-muted-foreground/70 text-sm sm:h-6 sm:text-xs"
        data-composer-context-control
      >
        {activeWorktreePath ? (
          <FolderGitIcon className="size-3" />
        ) : effectiveEnvMode === "worktree" ? (
          <FolderGit2Icon className="size-3" />
        ) : effectiveEnvMode === "cloud" ? (
          <CloudIcon className="size-3" />
        ) : (
          <FolderIcon className="size-3" />
        )}
        <ComposerContextLabel>
          {forceNewWorktree
            ? resolveEnvModeLabel("worktree", m)
            : effectiveEnvMode === "cloud" && cloudProviderLabel !== null
              ? m(msg`${{ vendor: cloudProviderLabel }} cloud`)
              : resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m)}
        </ComposerContextLabel>
      </span>
    );

    return (
      <SharedTooltipTrigger
        render={lockedRow}
        label={
          forceNewWorktree
            ? gt`Each model starts in its own worktree.`
            : (activeWorktreePath ??
              resolveLockedWorkspaceLabel(activeWorktreePath, effectiveEnvMode, m))
        }
      />
    );
  }

  return (
    <Select
      modal={false}
      value={effectiveEnvMode}
      onValueChange={(value: string | null) => {
        if (value === PREVIOUS_WORKTREE_SELECT_VALUE) {
          onUsePreviousWorktree?.();
          return;
        }
        if (value !== null && value.startsWith(CLOUD_PROVIDER_VALUE_PREFIX)) {
          if (effectiveEnvMode !== "cloud") onEnvModeChange("cloud");
          onCloudProviderChange?.(
            value.slice(CLOUD_PROVIDER_VALUE_PREFIX.length) as ProviderDriverKind,
          );
          return;
        }
        onEnvModeChange(value as EnvMode);
      }}
      items={envModeItems}
    >
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className="min-w-0 shrink"
            aria-label={gt`Workspace`}
            data-composer-shortcut="composer.workspace"
            data-composer-context-control
            onMouseDownCapture={stopContextMenuMouseDown}
          />
        }
        label={
          <>
            {effectiveEnvMode === "worktree"
              ? resolveEnvModeLabel("worktree", m)
              : effectiveEnvMode === "cloud"
                ? cloudModeLabel
                : resolveCurrentWorkspaceLabel(activeWorktreePath, m)}
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        {effectiveEnvMode === "worktree" ? (
          <FolderGit2Icon className="size-3" />
        ) : effectiveEnvMode === "cloud" ? (
          <CloudIcon className="size-3" />
        ) : activeWorktreePath ? (
          <FolderGitIcon className="size-3" />
        ) : (
          <FolderIcon className="size-3" />
        )}
        <ComposerContextLabel>
          <SelectValue />
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup
        alignItemWithTrigger={false}
        {...composerFloatingLayerProps}
        className={showPreviousWorktree ? "w-[min(21rem,calc(100vw-2rem))]" : undefined}
      >
        <SelectGroup>
          <SelectGroupLabel>
            <T>Workspace</T>
          </SelectGroupLabel>
          <SelectItem value="local">
            <span className="inline-flex items-center gap-1.5">
              {activeWorktreePath ? (
                <FolderGitIcon className="size-3" />
              ) : (
                <FolderIcon className="size-3" />
              )}
              {resolveCurrentWorkspaceLabel(activeWorktreePath, m)}
            </span>
          </SelectItem>
          <SelectItem value="worktree">
            <span className="inline-flex items-center gap-1.5">
              <FolderGit2Icon className="size-3" />
              {resolveEnvModeLabel("worktree", m)}
            </span>
          </SelectItem>
          {hasCloudProviders ? null : (
            <SelectItem value="cloud">
              <span className="inline-flex items-center gap-1.5">
                <CloudIcon className="size-3" />
                {resolveEnvModeLabel("cloud", m)}
              </span>
            </SelectItem>
          )}
          {showPreviousWorktree && previousWorktreeLabel ? (
            <SelectItem value={PREVIOUS_WORKTREE_SELECT_VALUE}>
              <PreviousWorktreeItemContent branch={previousWorktreeBranch} />
            </SelectItem>
          ) : null}
        </SelectGroup>
        {hasCloudProviders ? (
          <SelectGroup>
            <SelectGroupLabel>
              <T>Cloud</T>
            </SelectGroupLabel>
            {cloudProviderOptions.map((option) => (
              <SelectItem
                key={option.driverKind}
                value={`${CLOUD_PROVIDER_VALUE_PREFIX}${option.driverKind}`}
              >
                <span className="inline-flex w-full items-center gap-1.5">
                  <CloudIcon className="size-3 shrink-0" />
                  <span className="truncate">{option.label}</span>
                  {effectiveEnvMode === "cloud" && option.driverKind === cloudProviderDriver ? (
                    <span className="ml-auto pl-2 text-muted-foreground" aria-hidden="true">
                      ✓
                    </span>
                  ) : null}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        ) : null}
      </SelectPopup>
    </Select>
  );
});
