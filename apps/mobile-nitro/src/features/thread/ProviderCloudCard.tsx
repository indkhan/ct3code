import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { claudeCloudSessionUrl } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { threadHandoffEnvironment } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";

/**
 * apps/mobile's ProviderCloudNotice: Claude cloud progress lives on claude.ai, Antigravity
 * remote progress in the live terminal. Either way T3 watches the branch and can be told
 * the turn is done.
 */
export function ProviderCloudCard(props: { readonly thread: EnvironmentThreadShell }) {
  const { thread } = props;
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const providerCloud = thread.providerCloud;
  const canMarkDone = useAtomValue(
    threadHandoffEnvironment.markCloudDone.permissionAtom(thread.environmentId),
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
      ? m(msg("Antigravity remote turn finished"))
      : providerCloud.status === "failed"
        ? m(msg("Antigravity remote turn failed"))
        : providerCloud.status === "disconnected"
          ? m(msg("Antigravity remote disconnected"))
          : m(msg("Antigravity remote is working on this"))
    : providerCloud.status === "completed"
      ? m(msg("Claude Code cloud turn finished"))
      : providerCloud.status === "failed"
        ? m(msg("Claude Code cloud turn failed"))
        : providerCloud.status === "disconnected"
          ? m(msg("Claude Code cloud disconnected"))
          : m(msg("Claude Code cloud is working on this"));
  const description = active
    ? isAntigravityCloud
      ? m(
          msg`Live progress is in the terminal panel. When it returns to its prompt, CT3 Code posts the reply here and finishes the turn. It also watches ${{ branch: providerCloud.branch ?? "origin" }} for a pushed result, or choose Refresh / Mark done to finish sooner.`,
        )
      : m(
          msg`Live progress is on claude.ai. CT3 Code watches ${{ branch: providerCloud.branch ?? "origin" }} and posts the pushed commits here when the work lands, or choose Refresh / Mark done when nothing is pushed. The full reply stays on claude.ai.`,
        )
    : m(
        msg`Its result is on ${{ branch: providerCloud.branch ?? "the cloud branch" }}. Bring the branch back or open a PR from the side panel.`,
      );

  const markDone = async () => {
    setMarkingDone(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      threadHandoffEnvironment.markCloudDone,
      { environmentId: thread.environmentId, input: { threadId: thread.id } },
      { reportFailure: false },
    );
    setMarkingDone(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    alert(
      mNow(msg("Could not mark this cloud turn done")),
      errorDisplayMessage(failure, mNow) ?? mNow(msg("An error occurred.")),
    );
  };

  return (
    <View
      layout={{ gap: 8, padding: 12, borderWidth: 1 }}
      style={{ background: theme.screen, borderColor: theme.borderSubtle, cornerRadius: 12 }}
    >
      <Text
        fontSize={14}
        fontWeight="bold"
        color={providerCloud.status === "failed" ? theme.danger : theme.foreground}
      >
        {title}
      </Text>
      <Text fontSize={14} color={theme.secondary}>
        {description}
      </Text>
      {providerCloud.envFilesDelivered !== undefined &&
      providerCloud.envFilesDelivered.length > 0 ? (
        <Text fontSize={14} color={theme.secondary}>
          {m(msg`Env files sent: ${{ files: providerCloud.envFilesDelivered.join(", ") }}.`)}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", gap: 8 }}>
        {isAntigravityCloud ? (
          <Button
            label={m(msg("Open live terminal"))}
            icon="terminal"
            compact
            onPress={() =>
              navigation.push("ThreadTerminal", {
                environmentId: thread.environmentId,
                threadId: thread.id,
              })
            }
          />
        ) : sessionUrl !== null ? (
          <Button
            label={m(msg("Open on claude.ai"))}
            icon="arrow.up.right"
            compact
            onPress={() => void t3Platform().openURL(sessionUrl)}
          />
        ) : null}
        {active ? (
          <Button
            label={markingDone ? m(msg("Working…")) : m(msg("Refresh / Mark done"))}
            compact
            disabled={!canMarkDone || markingDone}
            onPress={() => void markDone()}
          />
        ) : null}
      </View>
    </View>
  );
}
