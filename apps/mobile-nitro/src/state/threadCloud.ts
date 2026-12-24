import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  cloudActionFailureTitle,
  createThreadCloudActions,
  nothingPushedCopy,
  runningSubagentsCopy,
} from "@t3tools/client-runtime/state/provider-cloud";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { alert, showAlert } from "../ui/uikit.ts";
import { threadHandoffEnvironment } from "./peerLinks.ts";
import { appAtomRegistry } from "./registry.ts";
import { environmentServerConfigsAtom } from "./threadList.ts";

const cloudActions = createThreadCloudActions({
  registry: appAtomRegistry,
  commands: threadHandoffEnvironment,
  providers: (environmentId) =>
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.providers ?? [],
  ask: async (count) => {
    const copy = runningSubagentsCopy(count, m);
    const pressed = await showAlert(copy.title, copy.description, [
      { title: m(msg("Cancel")), style: "cancel" },
      { title: copy.stop },
      { title: copy.wait },
    ]);
    return pressed === 1 ? "stop" : pressed === 2 ? "wait" : null;
  },
  onFailure: (_thread, action, error) =>
    alert(
      cloudActionFailureTitle(action, m),
      errorDisplayMessage(error, m) ?? m(msg("An error occurred.")),
    ),
  onNothingPushed: () => {
    const copy = nothingPushedCopy(m);
    alert(copy.title, copy.description);
  },
});

export const pendingCloudActionsAtom = cloudActions.pendingAtom;
export const runThreadCloudAction = cloudActions.run;
export const threadCloudMenuState = cloudActions.menuState;
