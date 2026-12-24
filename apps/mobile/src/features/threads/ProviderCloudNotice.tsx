import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  cloudSwitchWarning,
  cloudTurnNotice,
  providerCloudShowsMarkDone,
} from "@t3tools/client-runtime/state/provider-cloud";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { claudeCloudSessionUrl } from "@t3tools/contracts/model";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentServerConfig } from "../../state/entities";
import { pendingCloudActionsAtom, runThreadCloudAction } from "../../state/threadCloud";
import { threadHandoffEnvironment } from "../../state/threadHandoff";

/**
 * The provider-cloud notice above the composer, for a turn still under way or one that broke.
 * Antigravity's live progress is in the live terminal, Claude's session also opens on claude.ai.
 */
export function ProviderCloudNotice(props: {
  readonly thread: EnvironmentThreadShell;
  readonly onOpenLiveTerminal?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const providerCloud = props.thread.providerCloud;
  const canMarkDone = useAtomValue(
    threadHandoffEnvironment.markCloudDone.permissionAtom(props.thread.environmentId),
  );
  const markingDone = useAtomValue(pendingCloudActionsAtom, (pending) =>
    pending.has(scopedThreadKey(scopeThreadRef(props.thread.environmentId, props.thread.id))),
  );
  const notice = cloudTurnNotice(providerCloud, m);
  const config = useEnvironmentServerConfig(props.thread.environmentId);
  const nextDriver = config?.providers.find(
    (provider) => provider.instanceId === props.thread.modelSelection.instanceId,
  )?.driver;
  if (providerCloud === undefined) return null;
  const warning = cloudSwitchWarning(providerCloud, nextDriver, m);
  if (warning !== null) {
    return (
      <View className="px-4 pb-3">
        <View className="gap-0.5 rounded-2xl border border-border bg-card px-3.5 py-3">
          <Text className="font-t3-medium text-sm text-foreground">{warning.title}</Text>
          <Text className="text-xs text-foreground-muted">{warning.description}</Text>
        </View>
      </View>
    );
  }
  if (notice === null) return null;
  const isAntigravityCloud = providerCloud.providerDriver === "antigravity-cloud";
  const sessionUrl =
    providerCloud.providerDriver === "claude-cloud"
      ? claudeCloudSessionUrl(providerCloud.taskId)
      : null;
  const envFiles =
    providerCloud.envFilesDelivered !== undefined && providerCloud.envFilesDelivered.length > 0
      ? gt`Env files sent: ${{ files: providerCloud.envFilesDelivered.join(", ") }}.`
      : null;
  return (
    <View className="px-4 pb-3">
      <View className="gap-2 rounded-2xl border border-border bg-card px-3.5 py-3">
        <View className="flex-row items-start gap-3">
          <View className="pt-0.5">
            <SymbolView name="cloud" size={16} tintColorClassName="accent-icon-muted" />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="font-t3-medium text-sm text-foreground">{notice.title}</Text>
            <Text className="text-xs text-foreground-muted">{notice.description}</Text>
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
          {notice.active && providerCloudShowsMarkDone(providerCloud.providerDriver) ? (
            <Button
              label={gt`Refresh / Mark done`}
              tone="secondary"
              size="compact"
              disabled={!canMarkDone || markingDone}
              loading={markingDone}
              onPress={() => void runThreadCloudAction(props.thread, "markDone")}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}
