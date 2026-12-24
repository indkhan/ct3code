import { lazy, Suspense, useRef, useState, type ReactNode } from "react";

import { useCommandPaletteMount, useCommandPaletteStore } from "../commandPaletteStore";
import { ComposerHandleContext } from "../composerHandleContext";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { ThreadContextDragGhost } from "./chat/ThreadContextDragGhost";

const LazyCommandPaletteOverlay = lazy(() =>
  import("./CommandPalette").then((module) => ({ default: module.CommandPaletteOverlay })),
);

export function CommandPaletteShell({ children }: { readonly children: ReactNode }) {
  useCommandPaletteMount();
  const open = useCommandPaletteStore((state) => state.open);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const composerHandleRef = useRef<ChatComposerHandle | null>(null);

  return (
    <ComposerHandleContext value={composerHandleRef}>
      <ThreadContextDragGhost />
      <div className="contents" inert={open}>
        {children}
      </div>
      {mounted ? (
        <Suspense fallback={null}>
          <LazyCommandPaletteOverlay />
        </Suspense>
      ) : null}
    </ComposerHandleContext>
  );
}
