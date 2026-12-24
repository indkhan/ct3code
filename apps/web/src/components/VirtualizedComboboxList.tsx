import { LegendList } from "@legendapp/list/react";
import { type ReactNode, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { useLegendListRef } from "~/hooks/useLegendListRef";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { ComboboxListVirtualized } from "./ui/combobox";
import { getVirtualizedScrollFadeClassName } from "./ui/scroll-area";
import type {
  HighlightSnapshot,
  VirtualizedComboboxController,
} from "./VirtualizedComboboxController";

export {
  useVirtualizedCombobox,
  type VirtualizedComboboxController,
} from "./VirtualizedComboboxController";

const LIST_VERTICAL_PADDING = 4;
const DEFAULT_ESTIMATED_ITEM_SIZE = 32;
const MAX_LIST_HEIGHT = 320;
const DEFAULT_DRAW_DISTANCE = 160;
const LIST_STYLE = {
  paddingTop: LIST_VERTICAL_PADDING,
  paddingBottom: LIST_VERTICAL_PADDING,
} as const;

function identityKey(value: string) {
  return value;
}

function resolvePinnedIndex(items: readonly string[], highlight: HighlightSnapshot): number {
  if (highlight.key === null) return -1;
  if (items[highlight.index] === highlight.key) return highlight.index;
  return items.indexOf(highlight.key);
}

export interface VirtualizedComboboxListProps {
  readonly items: readonly string[];
  readonly controller: VirtualizedComboboxController;
  readonly getItemType?: ((item: string, index: number) => string) | undefined;
  readonly renderItem: (item: string, index: number) => ReactNode;
  readonly extraData?: unknown;
  /** Estimated row height in px used for first-frame sizing before measurement. */
  readonly estimatedItemSize?: number;
  /** Index to bring into view on open when reopening with a deep selection. */
  readonly initialSelectedIndex?: number;
  /** Current search query; transitions reset scroll to top while filtering. */
  readonly searchQuery?: string;
  readonly "aria-multiselectable"?: boolean;
  readonly "aria-label"?: string;
}

/**
 * Virtualized list body for searchable Combobox popups.
 * Sizes compactly for short lists, opens directly at deep selections, pins the active option,
 * and tracks scroll fades.
 */
export function VirtualizedComboboxList(props: VirtualizedComboboxListProps) {
  if (props.items.length === 0) return null;
  return <VirtualizedComboboxListInner {...props} />;
}

function VirtualizedComboboxListInner({
  items,
  controller,
  getItemType,
  renderItem,
  extraData,
  estimatedItemSize = DEFAULT_ESTIMATED_ITEM_SIZE,
  initialSelectedIndex,
  searchQuery,
  "aria-multiselectable": ariaMultiselectable,
  "aria-label": ariaLabel,
}: VirtualizedComboboxListProps) {
  const { listRef } = controller;
  const highlight = useSyncExternalStore(
    controller.subscribeHighlight,
    controller.getHighlightSnapshot,
    controller.getHighlightSnapshot,
  );
  const pinnedIndex = resolvePinnedIndex(items, highlight);

  const estimatedContentHeight = items.length * estimatedItemSize + LIST_VERTICAL_PADDING * 2;
  const estimatedHeight = Math.min(estimatedContentHeight, MAX_LIST_HEIGHT);
  const [initialScrollIndex] = useState(() =>
    initialSelectedIndex !== undefined && initialSelectedIndex > 0 && items.length > 5
      ? { index: initialSelectedIndex, viewPosition: 0.5 }
      : undefined,
  );
  const [layoutState, setLayoutState] = useState<{
    readonly height: number | null;
    readonly topFade: boolean;
    readonly bottomFade: boolean;
    readonly overflows: boolean;
  }>({
    height: null,
    topFade: false,
    bottomFade: false,
    overflows: estimatedContentHeight > MAX_LIST_HEIGHT,
  });

  const prevSearchRef = useRef((searchQuery ?? "").trim());

  // LegendList runs its data-change layout in a microtask during commit, so schedule scroll
  // resets after that microtask to act on the updated item count.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes LegendList scroll offset to top after its data-change microtask when the search query changes
  useLayoutEffect(() => {
    const nextSearch = (searchQuery ?? "").trim();
    const prevSearch = prevSearchRef.current;
    prevSearchRef.current = nextSearch;
    if (nextSearch === prevSearch) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      void listRef.current?.scrollToOffset({ offset: 0, animated: false });
    });
    return () => {
      cancelled = true;
    };
  }, [listRef, searchQuery]);

  const updateMetrics = useStableCallback(() => {
    const metrics = listRef.current?.getState();
    if (!metrics) return;
    const contentLength = Math.ceil(metrics.contentLength);
    const nextHeight = contentLength > 0 ? Math.min(contentLength, MAX_LIST_HEIGHT) : null;
    const nextTopFade = !metrics.isAtStart;
    const nextBottomFade = !metrics.isAtEnd;
    const nextOverflows = contentLength > MAX_LIST_HEIGHT || nextTopFade || nextBottomFade;
    setLayoutState((current) =>
      current.height === nextHeight &&
      current.topFade === nextTopFade &&
      current.bottomFade === nextBottomFade &&
      current.overflows === nextOverflows
        ? current
        : {
            height: nextHeight,
            topFade: nextTopFade,
            bottomFade: nextBottomFade,
            overflows: nextOverflows,
          },
    );
  });

  const scrollRef = useLegendListRef(listRef, updateMetrics);
  const combinedExtraData = { extraData, items };

  return (
    <div
      className="relative flex min-h-0 w-full flex-initial flex-col overflow-hidden"
      style={{ height: layoutState.height ?? estimatedHeight }}
    >
      <ComboboxListVirtualized
        flush
        aria-multiselectable={ariaMultiselectable}
        aria-label={ariaLabel}
        className="flex min-h-0 flex-1 flex-col"
      >
        <LegendList<string>
          ref={scrollRef}
          data={items}
          {...(initialScrollIndex ? { initialScrollIndex } : { initialScrollOffset: 0 })}
          keyExtractor={identityKey}
          {...(getItemType ? { getItemType } : {})}
          {...(pinnedIndex >= 0 ? { alwaysRender: { indices: [pinnedIndex] } } : {})}
          extraData={combinedExtraData}
          renderItem={({ item, index }) => renderItem(item, index)}
          estimatedItemSize={estimatedItemSize}
          drawDistance={DEFAULT_DRAW_DISTANCE}
          recycleItems={false}
          onScroll={updateMetrics}
          onLayout={updateMetrics}
          onReady={updateMetrics}
          style={LIST_STYLE}
          contentContainerClassName={layoutState.overflows ? "ps-1 pe-0" : "px-1"}
          className={cn(
            "min-h-0 h-full overflow-x-hidden overscroll-y-contain [&::-webkit-scrollbar-track]:my-1",
            layoutState.overflows && "scrollbar-gutter-stable",
            getVirtualizedScrollFadeClassName({
              top: layoutState.topFade,
              bottom: layoutState.bottomFade,
            }),
          )}
        />
      </ComboboxListVirtualized>
    </div>
  );
}
