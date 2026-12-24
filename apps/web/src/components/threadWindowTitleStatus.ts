import { THREAD_STATUS_TEXT } from "@t3tools/client-runtime/state/thread-activity-announcement";
import {
  resolveThreadListStatus,
  type ThreadListStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import { mSource } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/** What the window title says the open thread is doing, in the words its announcer uses. */
export function resolveWindowTitleThreadStatus(
  thread: ThreadListStatusInput,
  resolve: MessageResolver = mSource,
): string | null {
  // A guest waiting doesn't hide that the agent is still working.
  switch (resolveThreadListStatus({ ...thread, pendingGuestMessageCount: 0 })) {
    case "approval":
      return resolve(THREAD_STATUS_TEXT.approval);
    case "input":
      return resolve(THREAD_STATUS_TEXT.input);
    case "preparing":
    case "working":
      return resolve(THREAD_STATUS_TEXT.working);
    case "waiting":
      // Waiting on a child thread is still this turn, so it must not read as finished.
      return thread.runtime?.status === "running" ? resolve(THREAD_STATUS_TEXT.working) : null;
    default:
      return null;
  }
}
