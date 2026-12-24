import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  cloudSwitchWarning,
  cloudTurnNotice,
  providerCloudShowsMarkDone,
} from "@t3tools/client-runtime/state/provider-cloud";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { claudeCloudSessionUrl } from "@t3tools/contracts/model";
import type { OrchestrationV2ProviderCloudState } from "@t3tools/contracts/orchestrationV2";
import { useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, CloudIcon, TerminalIcon } from "lucide-react";

import { useOpenLink } from "~/browser/useOpenLink";
import { pendingCloudActionsAtom, runThreadCloudAction } from "~/state/threadCloud";
import { threadHandoffEnvironment } from "~/state/threadHandoff";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export interface ProviderCloudShell {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly providerCloud?: OrchestrationV2ProviderCloudState | undefined;
}

/**
 * The provider cloud notice above the composer, for a turn still under way or one that broke.
 * Antigravity's live progress is in the terminal panel, Claude's session also opens on claude.ai.
 */
export function useProviderCloudBannerItem(
  shell: ProviderCloudShell | null | undefined,
  threadRef: ScopedThreadRef | null | undefined,
  /** The driver the composer would send the next message to. */
  nextDriver: string | null,
  onOpenLiveTerminal?: (() => void) | undefined,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const m = useMessages();
  const openLink = useOpenLink(threadRef ?? null);
  const providerCloud = shell?.providerCloud;
  const isCloudThread = shell != null && providerCloud !== undefined;
  const canMarkDone = useAtomValue(
    threadHandoffEnvironment.markCloudDone.permissionAtom(
      isCloudThread ? shell.environmentId : null,
    ),
  );
  const markingDone = useAtomValue(pendingCloudActionsAtom, (pending) =>
    !isCloudThread
      ? false
      : pending.has(scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id))),
  );
  // Its result is already in the chat, and the header keeps Bring back.
  const notice = cloudTurnNotice(providerCloud, m);
  if (!isCloudThread) return null;
  const warning = cloudSwitchWarning(providerCloud, nextDriver, m);
  if (warning !== null) {
    return {
      id: `provider-cloud:${shell.id}:switch:${nextDriver}`,
      variant: "warning",
      icon: <CloudIcon />,
      ...warning,
    };
  }
  if (notice === null) return null;
  const isAntigravityCloud = providerCloud.providerDriver === "antigravity-cloud";
  const sessionUrl =
    providerCloud.providerDriver === "claude-cloud"
      ? claudeCloudSessionUrl(providerCloud.taskId)
      : null;
  const descriptionParts = [
    notice.description,
    ...(providerCloud.envFilesDelivered?.length
      ? [gt`Env files sent: ${{ files: providerCloud.envFilesDelivered.join(", ") }}.`]
      : []),
  ];
  return {
    id: `provider-cloud:${shell.id}:${providerCloud.status}`,
    variant: providerCloud.status === "failed" ? "error" : "info",
    icon: <CloudIcon />,
    title: notice.title,
    description: descriptionParts.join(" "),
    actions: (
      <>
        {isAntigravityCloud && onOpenLiveTerminal !== undefined ? (
          <Button size="xs" variant="ghost" onClick={onOpenLiveTerminal}>
            {gt`Open live terminal`}
            <TerminalIcon />
          </Button>
        ) : sessionUrl !== null ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void openLink(sessionUrl).catch(() => undefined)}
          >
            {gt`Open on claude.ai`}
            <ArrowUpRightIcon />
          </Button>
        ) : null}
        {notice.active && providerCloudShowsMarkDone(providerCloud.providerDriver) ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={!canMarkDone || markingDone}
            onClick={() =>
              void runThreadCloudAction(scopeThreadRef(shell.environmentId, shell.id), "markDone")
            }
          >
            {markingDone ? <Spinner size="sm" aria-hidden /> : null}
            {gt`Refresh / Mark done`}
          </Button>
        ) : null}
      </>
    ),
  };
}
