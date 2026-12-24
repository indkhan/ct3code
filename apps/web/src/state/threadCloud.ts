import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  cloudActionFailureTitle,
  createThreadCloudActions,
  nothingPushedCopy,
  type RunningSubagentsChoice,
  type ThreadCloudAction,
} from "@t3tools/client-runtime/state/provider-cloud";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";
import * as Atom from "effect/reactivity/Atom";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "./entities";
import { serverEnvironment } from "./server";
import { threadHandoffEnvironment } from "./threadHandoff";

export type { ThreadCloudAction };

interface SubagentQuestion {
  readonly count: number;
  readonly resolve: (choice: RunningSubagentsChoice | null) => void;
}

export const cloudMoveQuestionAtom = Atom.make<SubagentQuestion | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-cloud:subagent-question"),
);

export function answerCloudMoveQuestion(choice: RunningSubagentsChoice | null) {
  const question = appAtomRegistry.get(cloudMoveQuestionAtom);
  appAtomRegistry.set(cloudMoveQuestionAtom, null);
  question?.resolve(choice);
}

const cloudActions = createThreadCloudActions({
  registry: appAtomRegistry,
  commands: threadHandoffEnvironment,
  providers: (environmentId) =>
    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.providers ?? [],
  ask: (count) => {
    answerCloudMoveQuestion(null);
    return new Promise((resolve) => appAtomRegistry.set(cloudMoveQuestionAtom, { count, resolve }));
  },
  onFailure: (threadRef, action, error) => {
    void getMessages().then((m) =>
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: cloudActionFailureTitle(action, m),
          description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
          data: { threadRef },
        }),
      ),
    );
  },
  onNothingPushed: (threadRef) => {
    void getMessages().then((m) =>
      toastManager.add(
        stackedThreadToast({ type: "info", ...nothingPushedCopy(m), data: { threadRef } }),
      ),
    );
  },
});

export const pendingCloudActionsAtom = cloudActions.pendingAtom;

export function runThreadCloudAction(
  threadRef: ScopedThreadRef,
  action: ThreadCloudAction,
): Promise<void> {
  const thread = readThreadShell(threadRef);
  return thread === null ? Promise.resolve() : cloudActions.run(thread, action);
}

export const readThreadCloudMenuState = (threadRef: ScopedThreadRef) => {
  const { action, blocked } = cloudActions.menuState(readThreadShell(threadRef));
  return { cloudAction: action, cloudActionBlocked: blocked };
};
