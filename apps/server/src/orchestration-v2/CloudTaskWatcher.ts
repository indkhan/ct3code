import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export class CloudTaskWatcherError extends Schema.TaggedError<CloudTaskWatcherError>()(
  "CloudTaskWatcherError",
  {
    operation: Schema.Literals(["list-active-threads", "mark-disconnected"]),
    threadId: Schema.optional(ThreadId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Cloud task watcher failed during ${this.operation}.`;
  }
}

export class CloudTaskWatcher extends Context.Service<
  CloudTaskWatcher,
  {
    /**
     * Marks provider-cloud threads a server restart left in flight as disconnected, unless
     * recovery re-attached their turn. A re-attach that fails settles the thread itself.
     */
    readonly reconcileOnStartup: Effect.Effect<
      { readonly disconnected: number },
      CloudTaskWatcherError
    >;
  }
>()("t3/orchestration-v2/CloudTaskWatcher") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;

  const markDisconnected = Effect.fn("CloudTaskWatcher.markDisconnected")(function* (
    threadId: ThreadId,
  ) {
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError(
          (cause) => new CloudTaskWatcherError({ operation: "mark-disconnected", threadId, cause }),
        ),
      );
    const providerCloud = shell?.providerCloud;
    if (
      providerCloud === undefined ||
      (providerCloud.status !== "starting" && providerCloud.status !== "running")
    ) {
      return false;
    }
    const { runs } = yield* threads
      .getThreadRecords(threadId, ["runs"])
      .pipe(
        Effect.mapError(
          (cause) => new CloudTaskWatcherError({ operation: "mark-disconnected", threadId, cause }),
        ),
      );
    if (runs.some((run) => run.status === "starting" || run.status === "running")) return false;
    const now = yield* DateTime.now;
    yield* threads
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`command:cloud-watcher:${threadId}:${DateTime.formatIso(now)}`),
        threadId,
        providerCloud: { ...providerCloud, status: "disconnected" },
      })
      .pipe(
        Effect.mapError(
          (cause) => new CloudTaskWatcherError({ operation: "mark-disconnected", threadId, cause }),
        ),
      );
    return true;
  });

  const reconcileOnStartup = Effect.gen(function* () {
    const threadIds = yield* projections
      .listActiveProviderCloudThreads()
      .pipe(
        Effect.mapError(
          (cause) => new CloudTaskWatcherError({ operation: "list-active-threads", cause }),
        ),
      );
    let disconnected = 0;
    for (const threadId of threadIds) {
      const marked = yield* markDisconnected(threadId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Cloud task watcher could not disconnect a thread", {
            threadId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(false)),
        ),
      );
      if (marked) disconnected += 1;
    }
    if (disconnected > 0) {
      yield* Effect.logInfo("Cloud task watcher disconnected threads left by a restart", {
        disconnected,
      });
    }
    return { disconnected };
  }).pipe(Effect.withSpan("CloudTaskWatcher.reconcileOnStartup"));

  return CloudTaskWatcher.of({ reconcileOnStartup });
});

export const layer: Layer.Layer<
  CloudTaskWatcher,
  never,
  ProjectionStore.ProjectionStoreV2 | ThreadManagement.ThreadManagementService
> = Layer.effect(CloudTaskWatcher, make);
