import type { AnyRouter } from "@tanstack/react-router";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { useGuideRunStore, type GuideRunWatch } from "./guideRunStore";
import type { MessageResolver } from "~/i18n/messages";

type WatchGuideRun = typeof import("./PullRequestGuideRunWatcher").watchGuideRun;

/** Polls every watched guide run and announces each one when it settles. App-lifetime. */
export function startGuideRunNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  m: MessageResolver,
): () => void {
  let disposed = false;
  let watchImpl: WatchGuideRun | null = null;
  let loadPromise: Promise<WatchGuideRun> | null = null;
  const running = new Map<string, () => void>();

  const syncWithImpl = (watches: Readonly<Record<string, GuideRunWatch>>, impl: WatchGuideRun) => {
    if (disposed) return;
    for (const [key, stop] of running) {
      if (watches[key] !== undefined) continue;
      running.delete(key);
      stop();
    }
    for (const [key, watch] of Object.entries(watches)) {
      if (running.has(key)) continue;
      const stop = impl(registry, router, key, watch, m);
      // The first read can settle the run before it is recorded as running.
      if (useGuideRunStore.getState().watches[key] === watch) running.set(key, stop);
      else stop();
    }
  };

  const sync = (watches: Readonly<Record<string, GuideRunWatch>>) => {
    if (disposed) return;
    if (watchImpl !== null) {
      syncWithImpl(watches, watchImpl);
      return;
    }
    if (Object.keys(watches).length === 0) return;
    loadPromise ??= import("./PullRequestGuideRunWatcher").then((module) => {
      watchImpl = module.watchGuideRun;
      return watchImpl;
    });
    void loadPromise.then((impl) => {
      if (!disposed) syncWithImpl(useGuideRunStore.getState().watches, impl);
    });
  };

  sync(useGuideRunStore.getState().watches);
  const unsubscribe = useGuideRunStore.subscribe((state, previous) => {
    if (state.watches !== previous.watches) sync(state.watches);
  });
  return () => {
    disposed = true;
    unsubscribe();
    for (const stop of running.values()) stop();
    running.clear();
  };
}
