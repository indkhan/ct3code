import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

const remoteStops = new Map<ThreadId, Fiber.Fiber<void>>();

/**
 * Ends a stopped turn in the vendor's cloud. It outlives the provider session, which can close as
 * soon as CT3 Code's side of the turn has ended.
 */
export const stopInCloud = Effect.fn("stopInCloud")(function* (
  threadId: ThreadId,
  stop: Effect.Effect<void>,
) {
  const previous = remoteStops.get(threadId);
  if (previous !== undefined) {
    yield* Effect.forkDetach(Fiber.interrupt(previous));
  }
  const stopping = yield* Effect.forkDetach(stop);
  remoteStops.set(threadId, stopping);
  stopping.addObserver(() => {
    if (remoteStops.get(threadId) === stopping) remoteStops.delete(threadId);
  });
});

/** A message sent while the cloud still ends the previous turn is refused or taken for part of it. */
export const awaitStopInCloud = Effect.fn("awaitStopInCloud")(function* (threadId: ThreadId) {
  const stopping = remoteStops.get(threadId);
  if (stopping !== undefined) yield* Fiber.await(stopping);
});
