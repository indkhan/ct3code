import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useRef, useState } from "react";

const VIRTUALIZED_COMBOBOX_SCROLL_MARGIN = { start: 24, end: 24 } as const;

export interface HighlightSnapshot {
  readonly key: string | null;
  readonly index: number;
}

const EMPTY_HIGHLIGHT: HighlightSnapshot = { key: null, index: -1 };

// Keeps live highlight state outside the parent menu so pointer hover never re-renders the popup.
class VirtualizedComboboxHighlightStore {
  private current: HighlightSnapshot = EMPTY_HIGHLIGHT;
  private readonly listeners = new Set<() => void>();

  readonly getSnapshot = (): HighlightSnapshot => this.current;

  readonly getKey = (): string | null => this.current.key;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(key: string | null, index: number): void {
    const nextIndex = key !== null && index >= 0 ? index : -1;
    const nextKey = nextIndex >= 0 ? key : null;
    if (this.current.key === nextKey && this.current.index === nextIndex) {
      return;
    }
    this.current = nextIndex < 0 ? EMPTY_HIGHLIGHT : { key: nextKey, index: nextIndex };
    for (const listener of this.listeners) {
      listener();
    }
  }

  readonly clear = (): void => {
    this.set(null, -1);
  };
}

function scrollVirtualizedComboboxIndexIntoView(list: LegendListRef | null, index: number) {
  if (!list || index < 0) return;
  if (index === 0) {
    void list.scrollToOffset({ offset: 0, animated: false });
    return;
  }
  void list.scrollIndexIntoView({
    index,
    animated: false,
    viewportMargin: VIRTUALIZED_COMBOBOX_SCROLL_MARGIN,
  });
}

export interface VirtualizedComboboxController {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly getHighlightedKey: () => string | null;
  readonly clearHighlight: () => void;
  readonly onItemHighlighted: (
    open: boolean,
    key: string | undefined,
    eventDetails: { readonly index: number; readonly reason: string },
  ) => void;
  readonly subscribeHighlight: (listener: () => void) => () => void;
  readonly getHighlightSnapshot: () => HighlightSnapshot;
}

/**
 * Coordinates LegendList scrolling and live highlighted-row pinning for a virtualized Combobox
 * without storing highlight state in the parent menu.
 */
export function useVirtualizedCombobox(): VirtualizedComboboxController {
  const listRef = useRef<LegendListRef | null>(null);
  const [highlightStore] = useState(() => new VirtualizedComboboxHighlightStore());

  return {
    listRef,
    getHighlightedKey: highlightStore.getKey,
    clearHighlight: highlightStore.clear,
    onItemHighlighted: (open, key, eventDetails) => {
      highlightStore.set(typeof key === "string" ? key : null, eventDetails.index);
      if (!open || eventDetails.index < 0 || eventDetails.reason === "pointer") {
        return;
      }
      scrollVirtualizedComboboxIndexIntoView(listRef.current, eventDetails.index);
    },
    subscribeHighlight: highlightStore.subscribe,
    getHighlightSnapshot: highlightStore.getSnapshot,
  };
}
