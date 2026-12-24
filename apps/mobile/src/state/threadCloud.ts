import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  cloudActionFailureTitle,
  createThreadCloudActions,
  nothingPushedCopy,
  runningSubagentsCopy,
} from "@t3tools/client-runtime/state/provider-cloud";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom } from "./server";
import { threadHandoffEnvironment } from "./threadHandoff";

const cloudActions = createThreadCloudActions({
  registry: appAtomRegistry,
  commands: threadHandoffEnvironment,
  providers: (environmentId) =>
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.providers ?? [],
  ask: async (count) => {
    const m = await getMessages();
    const copy = runningSubagentsCopy(count, m);
    return new Promise((resolve) =>
      Dialog.alert(
        copy.title,
        copy.description,
        [
          { text: m(msg("Cancel")), style: "cancel", onPress: () => resolve(null) },
          { text: copy.stop, onPress: () => resolve("stop") },
          { text: copy.wait, onPress: () => resolve("wait") },
        ],
        { cancelable: true, onDismiss: () => resolve(null) },
      ),
    );
  },
  onFailure: (_thread, action, error) => {
    void getMessages().then((m) =>
      Dialog.alert(
        cloudActionFailureTitle(action, m),
        errorDisplayMessage(error, m) ?? m(msg("An error occurred.")),
      ),
    );
  },
  onNothingPushed: () => {
    void getMessages().then((m) => {
      const copy = nothingPushedCopy(m);
      Dialog.alert(copy.title, copy.description);
    });
  },
});

export const pendingCloudActionsAtom = cloudActions.pendingAtom;
export const runThreadCloudAction = cloudActions.run;
export const threadCloudMenuState = cloudActions.menuState;
