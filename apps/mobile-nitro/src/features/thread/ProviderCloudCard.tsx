import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  cloudSwitchWarning,
  cloudTurnNotice,
  providerCloudShowsMarkDone,
} from "@t3tools/client-runtime/state/provider-cloud";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { claudeCloudSessionUrl } from "@t3tools/contracts/model";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { threadHandoffEnvironment } from "../../state/peerLinks.ts";
import { serverEnvironment } from "../../state/server.ts";
import { composerSettingsAtom } from "../../state/threads.ts";
import { pendingCloudActionsAtom, runThreadCloudAction } from "../../state/threadCloud.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";

/** apps/mobile's ProviderCloudNotice. */
export function ProviderCloudCard(props: { readonly thread: EnvironmentThreadShell }) {
  const { thread } = props;
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const providerCloud = thread.providerCloud;
  const canMarkDone = useAtomValue(
    threadHandoffEnvironment.markCloudDone.permissionAtom(thread.environmentId),
  );
  const markingDone = useAtomValue(pendingCloudActionsAtom, (pending) =>
    pending.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
  );
  const notice = cloudTurnNotice(providerCloud, m);
  const config = useAtomValue(serverEnvironment.configValueAtom(thread.environmentId));
  const picked = useAtomValue(
    composerSettingsAtom(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const nextInstanceId = (picked.modelSelection ?? thread.modelSelection).instanceId;
  const nextDriver = config?.providers.find(
    (provider) => provider.instanceId === nextInstanceId,
  )?.driver;
  if (providerCloud === undefined) return null;
  const warning = cloudSwitchWarning(providerCloud, nextDriver, m);
  if (warning !== null) {
    return (
      <View
        layout={{ gap: 8, padding: 12, borderWidth: 1 }}
        style={{ background: theme.screen, borderColor: theme.borderSubtle, cornerRadius: 12 }}
      >
        <Text fontSize={14} fontWeight="bold" color={theme.foreground}>
          {warning.title}
        </Text>
        <Text fontSize={14} color={theme.secondary}>
          {warning.description}
        </Text>
      </View>
    );
  }
  if (notice === null) return null;
  const isAntigravityCloud = providerCloud.providerDriver === "antigravity-cloud";
  const sessionUrl =
    providerCloud.providerDriver === "claude-cloud"
      ? claudeCloudSessionUrl(providerCloud.taskId)
      : null;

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
        {notice.title}
      </Text>
      <Text fontSize={14} color={theme.secondary}>
        {notice.description}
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
        {notice.active && providerCloudShowsMarkDone(providerCloud.providerDriver) ? (
          <Button
            label={markingDone ? m(msg("Working…")) : m(msg("Refresh / Mark done"))}
            compact
            disabled={!canMarkDone || markingDone}
            onPress={() => void runThreadCloudAction(thread, "markDone")}
          />
        ) : null}
      </View>
    </View>
  );
}
