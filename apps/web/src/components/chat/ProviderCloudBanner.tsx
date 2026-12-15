import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OrchestrationV2ProviderCloudState,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, CloudIcon } from "lucide-react";
import { useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { threadHandoffEnvironment } from "~/state/threadHandoff";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

export interface ProviderCloudShell {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly providerCloud?: OrchestrationV2ProviderCloudState | undefined;
}

/**
 * The Claude cloud notice above the composer: live progress lives on claude.ai (opened through
 * T3's link handling, the desktop preview panel where available), while T3 watches the branch
 * and can be told the turn is done.
 */
export function useProviderCloudBannerItem(
  shell: ProviderCloudShell | null | undefined,
  threadRef: ScopedThreadRef | null | undefined,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const openLink = useOpenLink(threadRef ?? null);
  const markDone = useAtomCommand(threadHandoffEnvironment.markCloudDone, {
    reportFailure: false,
  });
  const canMarkDone = useAtomValue(
    threadHandoffEnvironment.markCloudDone.permissionAtom(shell?.environmentId ?? null),
  );
  const [markingDone, setMarkingDone] = useState(false);
  const providerCloud = shell?.providerCloud;
  if (
    shell == null ||
    providerCloud === undefined ||
    providerCloud.providerDriver !== "claude-cloud"
  ) {
    return null;
  }
  const envFiles =
    providerCloud.envFilesDelivered !== undefined && providerCloud.envFilesDelivered.length > 0
      ? gt`Env files sent: ${{ files: providerCloud.envFilesDelivered.join(", ") }}.`
      : null;
  const active = providerCloud.status === "starting" || providerCloud.status === "running";
  const title =
    providerCloud.status === "completed"
      ? gt`Claude Code cloud turn finished`
      : providerCloud.status === "failed"
        ? gt`Claude Code cloud turn failed`
        : providerCloud.status === "disconnected"
          ? gt`Claude Code cloud disconnected`
          : gt`Claude Code cloud is working on this`;
  const descriptionParts = [
    active
      ? gt`Live progress is on claude.ai. T3 Code is watching ${{ branch: providerCloud.branch ?? "origin" }} for the pushed result, or choose Refresh / Mark done when this turn needs no more code.`
      : gt`Its result is on ${{ branch: providerCloud.branch ?? "the cloud branch" }}. Bring the branch back or open a PR from the side panel.`,
    envFiles,
  ].filter((part): part is string => part !== null);
  const runMarkDone = () => {
    setMarkingDone(true);
    void markDone({
      environmentId: shell.environmentId,
      input: { threadId: shell.id },
    }).then((result) => {
      setMarkingDone(false);
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not mark this cloud turn done`,
          ...(error instanceof Error ? { description: error.message } : {}),
          data: { threadRef: scopeThreadRef(shell.environmentId, shell.id) },
        }),
      );
    });
  };
  return {
    id: `provider-cloud:${shell.id}:${providerCloud.status}`,
    variant: providerCloud.status === "failed" ? "error" : "info",
    icon: <CloudIcon />,
    title,
    description: descriptionParts.join(" "),
    actions: (
      <>
        {providerCloud.remoteUrl !== null ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              if (providerCloud.remoteUrl !== null) {
                void openLink(providerCloud.remoteUrl).catch(() => undefined);
              }
            }}
          >
            {gt`Open on claude.ai`}
            <ArrowUpRightIcon />
          </Button>
        ) : null}
        {active ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={!canMarkDone || markingDone}
            onClick={runMarkDone}
          >
            {markingDone ? <Spinner size="sm" aria-hidden /> : null}
            {gt`Refresh / Mark done`}
          </Button>
        ) : null}
      </>
    ),
  };
}
