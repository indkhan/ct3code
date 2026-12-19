import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { claudeCloudSessionUrl } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { threadHandoffEnvironment } from "../../state/threadHandoff";
import { useAtomCommand } from "../../state/use-atom-command";

/**
 * The provider-cloud notice above the composer, as web's ProviderCloudBanner: Claude cloud
 * progress lives on claude.ai, Antigravity remote progress in the live terminal. Either way
 * T3 watches the branch and can be told the turn is done.
 */
export function ProviderCloudNotice(props: {
  readonly thread: EnvironmentThreadShell;
  readonly onOpenLiveTerminal?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const providerCloud = props.thread.providerCloud;
  const markDone = useAtomCommand(threadHandoffEnvironment.markCloudDone, { reportFailure: false });
  const canMarkDone = useAtomValue(
    threadHandoffEnvironment.markCloudDone.permissionAtom(props.thread.environmentId),
  );
  const [markingDone, setMarkingDone] = useState(false);
  if (
    providerCloud === undefined ||
    (providerCloud.providerDriver !== "claude-cloud" &&
      providerCloud.providerDriver !== "antigravity-cloud")
  ) {
    return null;
  }
  const isAntigravityCloud = providerCloud.providerDriver === "antigravity-cloud";
  const sessionUrl = isAntigravityCloud ? null : claudeCloudSessionUrl(providerCloud.taskId);
  const active = providerCloud.status === "starting" || providerCloud.status === "running";
  const title = isAntigravityCloud
    ? providerCloud.status === "completed"
      ? gt`Antigravity remote turn finished`
      : providerCloud.status === "failed"
        ? gt`Antigravity remote turn failed`
        : providerCloud.status === "disconnected"
          ? gt`Antigravity remote disconnected`
          : gt`Antigravity remote is working on this`
    : providerCloud.status === "completed"
      ? gt`Claude Code cloud turn finished`
      : providerCloud.status === "failed"
        ? gt`Claude Code cloud turn failed`
        : providerCloud.status === "disconnected"
          ? gt`Claude Code cloud disconnected`
          : gt`Claude Code cloud is working on this`;
  const description = active
    ? isAntigravityCloud
      ? gt`Live progress is in the terminal panel. When it returns to its prompt, CT3 Code posts the reply here and finishes the turn. It also watches ${{ branch: providerCloud.branch ?? "origin" }} for a pushed result, or choose Refresh / Mark done to finish sooner.`
      : gt`Live progress is on claude.ai. CT3 Code watches ${{ branch: providerCloud.branch ?? "origin" }} and posts the pushed commits here when the work lands, or choose Refresh / Mark done when nothing is pushed. The full reply stays on claude.ai.`
    : gt`Its result is on ${{ branch: providerCloud.branch ?? "the cloud branch" }}. Bring the branch back or open a PR from the side panel.`;
  const envFiles =
    providerCloud.envFilesDelivered !== undefined && providerCloud.envFilesDelivered.length > 0
      ? gt`Env files sent: ${{ files: providerCloud.envFilesDelivered.join(", ") }}.`
      : null;
  const runMarkDone = () => {
    setMarkingDone(true);
    void markDone({
      environmentId: props.thread.environmentId,
      input: { threadId: props.thread.id },
    }).then((result) => {
      setMarkingDone(false);
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not mark this cloud turn done`,
        errorDisplayMessage(error, m) ?? gt`An error occurred.`,
      );
    });
  };
  return (
    <View className="px-4 pb-3">
      <View className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3">
        <View className="flex-row items-start gap-3">
          <View className="pt-0.5">
            <SymbolView name="cloud" size={16} tintColorClassName="accent-icon-muted" />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="font-t3-medium text-sm text-foreground">{title}</Text>
            <Text className="text-xs text-foreground-muted">{description}</Text>
            {envFiles !== null ? (
              <Text className="text-xs text-foreground-muted">{envFiles}</Text>
            ) : null}
          </View>
        </View>
        <View className="flex-row flex-wrap gap-2">
          {isAntigravityCloud && props.onOpenLiveTerminal !== undefined ? (
            <Button
              label={gt`Open live terminal`}
              tone="secondary"
              size="compact"
              onPress={props.onOpenLiveTerminal}
            />
          ) : sessionUrl !== null ? (
            <Button
              label={gt`Open on claude.ai`}
              tone="secondary"
              size="compact"
              onPress={() => void tryOpenExternalUrl(sessionUrl)}
            />
          ) : null}
          {active ? (
            <Button
              label={gt`Refresh / Mark done`}
              tone="secondary"
              size="compact"
              disabled={!canMarkDone || markingDone}
              loading={markingDone}
              onPress={runMarkDone}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}
