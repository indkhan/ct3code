import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  cloudMoveDriverForThread,
  cloudThreadCanComeBack,
  runningSubagentsCopy,
} from "@t3tools/client-runtime/state/provider-cloud";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { CloudDownloadIcon, CloudUploadIcon } from "lucide-react";

import { useThreadShell } from "~/state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import {
  answerCloudMoveQuestion,
  cloudMoveQuestionAtom,
  pendingCloudActionsAtom,
  runThreadCloudAction,
} from "~/state/threadCloud";
import { threadHandoffEnvironment } from "~/state/threadHandoff";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";

/** Asks whether a move waits for running subagents or stops them. */
export function CloudMoveQuestionHost() {
  const m = useMessages();
  const question = useAtomValue(cloudMoveQuestionAtom);
  if (question === null) return null;
  const copy = runningSubagentsCopy(question.count, m);
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) answerCloudMoveQuestion(null);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>{copy.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="ghost" onClick={() => answerCloudMoveQuestion(null)}>
            <T>Cancel</T>
          </Button>
          <Button variant="outline" onClick={() => answerCloudMoveQuestion("stop")}>
            {copy.stop}
          </Button>
          <Button onClick={() => answerCloudMoveQuestion("wait")}>{copy.wait}</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** The header's one-click way to the cloud and back. */
export function ThreadCloudButton({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const thread = useThreadShell(threadRef);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(threadRef.environmentId) ?? [];
  const threadKey = scopedThreadKey(threadRef);
  const pending = useAtomValue(pendingCloudActionsAtom, (actions) => actions.get(threadKey));
  const canMove = useAtomValue(
    threadHandoffEnvironment.moveToCloud.permissionAtom(threadRef.environmentId),
  );
  const canBringBack = useAtomValue(
    threadHandoffEnvironment.bringBackFromCloud.permissionAtom(threadRef.environmentId),
  );
  if (thread === null) return null;
  const inCloud = thread.providerCloud !== undefined;
  if (
    inCloud ? !canBringBack : !canMove || cloudMoveDriverForThread(thread, providers) === undefined
  ) {
    return null;
  }
  const label = inCloud ? gt`Bring back` : gt`Continue in cloud`;
  const Icon = inCloud ? CloudDownloadIcon : CloudUploadIcon;
  const waiting = inCloud && !cloudThreadCanComeBack(thread);
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant="ghost"
          aria-label={label}
          aria-disabled={waiting}
          disabled={pending !== undefined}
          onClick={() => {
            if (!waiting) void runThreadCloudAction(threadRef, inCloud ? "bringBack" : "move");
          }}
        />
      }
      label={
        waiting
          ? gt`Stop the cloud turn or let it finish, then bring the thread back`
          : inCloud
            ? gt`Continue this thread on this machine with the code from its cloud branch`
            : gt`Continue this thread in the cloud with its code and history`
      }
    >
      {pending === undefined ? <Icon aria-hidden /> : <Spinner size="sm" aria-hidden />}
      <span className="hidden @3xl/chat-header:inline">{label}</span>
    </SharedTooltipTrigger>
  );
}
