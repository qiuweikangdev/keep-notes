import { useVirtualizer } from "@tanstack/react-virtual";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type UIEvent,
} from "react";

import { useEditorStore } from "@/store/editor.store";
import { useUIStore } from "@/store/ui.store";
import { getThemeConfig } from "@/config/themes";
import { richPaneViewStateRegistry } from "@/features/editor/lib/editor-runtime";
import {
  resolveRichPreviewAnchor,
  type RichPreviewAnchor,
} from "@/features/editor/lib/rich-preview-anchor";
import type { RichPaneKey } from "@/features/editor/lib/rich-pane-view-state";
import type { RichPreviewCache as PreviewCache } from "@/features/editor/lib/rich-preview-cache";
import {
  createEditorCodeLineTarget,
  readEditorCodeViewportAnchor,
} from "@/features/editor/lib/editor-code-viewport";
import {
  readEditorViewportAnchor,
  resolveEditorViewportTargetOffset,
  scheduleStableEditorBlockScroll,
} from "@/features/editor/lib/editor-viewport";

type RichPreviewCache = Pick<
  PreviewCache,
  "subscribeBlock" | "getBlockSnapshot" | "subscribe" | "getSnapshot"
>;

interface VirtualRichPreviewProps {
  paneKey: RichPaneKey;
  cache: RichPreviewCache;
  isLive?: boolean;
  onActivate: (anchor: RichPreviewAnchor | null) => void;
}

interface VirtualRichPreviewBlockProps {
  paneKey: RichPaneKey;
  cache: RichPreviewCache;
  isLive: boolean;
  id: string;
  index: number;
  measureElement: (element: HTMLDivElement | null) => void;
  start: number;
}

interface CaretPositionResult {
  offset: number;
  offsetNode: Node;
}

interface CaretDocument extends Omit<
  Document,
  "caretPositionFromPoint" | "caretRangeFromPoint"
> {
  caretPositionFromPoint?: (x: number, y: number) => CaretPositionResult | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
}

// 大文档块平均高度显著高于单行文本；更接近真实值可减少首轮测量与快速滚动时的挂载量。
const estimateBlockSize = () => 64;
const SYSTEM_COLOR_SCHEME_QUERY = "(prefers-color-scheme: dark)";
// 所有被动窗格共享一个只读系统主题源，避免重复执行全局主题副作用。
const systemColorSchemeListeners = new Set<() => void>();
let systemColorSchemeMedia: MediaQueryList | null = null;
let observedSystemColorSchemeMedia: MediaQueryList | null = null;

function getSystemColorSchemeMedia(): MediaQueryList | null {
  if (systemColorSchemeMedia) return systemColorSchemeMedia;
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return null;
  }
  systemColorSchemeMedia = window.matchMedia(SYSTEM_COLOR_SCHEME_QUERY);
  return systemColorSchemeMedia;
}

function publishSystemColorScheme(): void {
  for (const listener of Array.from(systemColorSchemeListeners)) listener();
}

function subscribeSystemColorScheme(listener: () => void): () => void {
  systemColorSchemeListeners.add(listener);
  if (systemColorSchemeListeners.size === 1) {
    const media = getSystemColorSchemeMedia();
    if (media) {
      media.addEventListener("change", publishSystemColorScheme);
      observedSystemColorSchemeMedia = media;
    }
  }

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    systemColorSchemeListeners.delete(listener);
    if (systemColorSchemeListeners.size > 0) return;

    // 最后一个窗格卸载时按原始对象和处理器解绑，保证 HMR/重挂载身份安全。
    observedSystemColorSchemeMedia?.removeEventListener(
      "change",
      publishSystemColorScheme,
    );
    observedSystemColorSchemeMedia = null;
    systemColorSchemeMedia = null;
  };
}

function getSystemColorSchemeSnapshot(): boolean {
  return getSystemColorSchemeMedia()?.matches ?? false;
}

function subscribeStaticColorScheme(): () => void {
  return () => {};
}

function getLightColorSchemeSnapshot(): false {
  return false;
}

function usePreviewBlock(cache: RichPreviewCache, id: string, isLive: boolean) {
  const subscribe = useCallback(
    (listener: () => void) =>
      isLive ? () => {} : cache.subscribeBlock(id, listener),
    [cache, id, isLive],
  );
  const getSnapshot = useCallback(
    () => cache.getBlockSnapshot(id),
    [cache, id],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const VirtualRichPreviewBlock = memo(function VirtualRichPreviewBlock({
  cache,
  isLive,
  id,
  index,
  measureElement,
  paneKey,
  start,
}: VirtualRichPreviewBlockProps) {
  const block = usePreviewBlock(cache, id, isLive);
  // 仅布局发生变化时复用 HTML 对象，避免 React 重新创建滚动中的表格。
  const html = useMemo(() => ({ __html: block?.html ?? "" }), [block?.html]);
  const tableHtml =
    !isLive && block?.html.includes("tableWrapper") ? html : null;
  const measureTable = useCallback(
    (element: HTMLDivElement | null) => {
      // 虚拟块重新挂载或快照更换时，innerHTML 不会保留原来的滚动位置。
      if (element && tableHtml)
        richPaneViewStateRegistry.restoreTableScroll(paneKey, element);
      measureElement(element);
    },
    [measureElement, paneKey, tableHtml],
  );

  return (
    <div
      className="rich-virtual-preview__block"
      data-block-id={id}
      data-index={index}
      data-rich-preview-block=""
      ref={tableHtml ? measureTable : measureElement}
      style={{
        left: 0,
        position: "absolute",
        top: 0,
        minHeight: block ? undefined : 64,
        transform: `translateY(${start}px)`,
      }}
      // HTML 来自路径级 BlockNote 实例的 blocksToFullHTML，预览层只消费可信缓存。
      dangerouslySetInnerHTML={html}
    />
  );
});

function toNode(target: EventTarget | null): Node | null {
  if (!target || typeof target !== "object" || !("nodeType" in target)) {
    return null;
  }
  return target as Node;
}

function getPointerBlock(
  target: Node | null,
  preview: HTMLElement,
): HTMLElement | null {
  if (!target) return null;
  const element =
    target.nodeType === Node.ELEMENT_NODE
      ? (target as Element)
      : target.parentElement;
  const block = element?.closest<HTMLElement>("[data-block-id]") ?? null;
  return block && preview.contains(block) ? block : null;
}

function resolvePointerAnchor(
  event: PointerEvent<HTMLDivElement>,
): RichPreviewAnchor | null {
  const preview = event.currentTarget;
  const ownerDocument = preview.ownerDocument as CaretDocument;
  const eventTarget = toNode(event.nativeEvent.target) ?? toNode(event.target);
  const pointerBlock = getPointerBlock(eventTarget, preview);

  if (!pointerBlock) return null;

  if (
    eventTarget?.nodeType === Node.ELEMENT_NODE &&
    (eventTarget as Element).closest("img")
  ) {
    return resolveRichPreviewAnchor(eventTarget, 0);
  }

  const caretPosition = ownerDocument.caretPositionFromPoint?.(
    event.clientX,
    event.clientY,
  );
  if (
    caretPosition &&
    getPointerBlock(caretPosition.offsetNode, preview) === pointerBlock
  ) {
    return resolveRichPreviewAnchor(
      caretPosition.offsetNode,
      caretPosition.offset,
    );
  }

  const caretRange = ownerDocument.caretRangeFromPoint?.(
    event.clientX,
    event.clientY,
  );
  if (
    caretRange &&
    getPointerBlock(caretRange.startContainer, preview) === pointerBlock
  ) {
    return resolveRichPreviewAnchor(
      caretRange.startContainer,
      caretRange.startOffset,
    );
  }

  return resolveRichPreviewAnchor(pointerBlock, 0);
}

function findPreviewBlock(
  preview: HTMLElement,
  blockId: string,
): HTMLElement | null {
  for (const block of preview.querySelectorAll<HTMLElement>(
    "[data-rich-preview-block]",
  )) {
    if (block.dataset.blockId === blockId) return block;
  }
  return null;
}

function readPreviewViewportAnchor(preview: HTMLElement) {
  const anchor = readEditorViewportAnchor(
    preview,
    preview.querySelectorAll<HTMLElement>("[data-rich-preview-block]"),
    (block) => block.dataset.blockId ?? null,
  );
  const block = anchor.topBlockId
    ? findPreviewBlock(preview, anchor.topBlockId)
    : null;
  if (!block) return anchor;

  const bounds = preview.getBoundingClientRect();
  return {
    ...anchor,
    ...readEditorCodeViewportAnchor(block, preview, {
      x: bounds.left + Math.max(1, bounds.width / 2),
      y: Math.min(bounds.bottom - 1, bounds.top + 24),
    }),
  };
}

export function VirtualRichPreview({
  paneKey,
  cache,
  isLive = false,
  onActivate,
}: VirtualRichPreviewProps) {
  const appearance = useEditorStore((state) => state.appearance);
  const theme = useUIStore((state) => state.theme);
  const observesSystemColorScheme = theme === "system";
  const systemIsDark = useSyncExternalStore(
    observesSystemColorScheme
      ? subscribeSystemColorScheme
      : subscribeStaticColorScheme,
    observesSystemColorScheme
      ? getSystemColorSchemeSnapshot
      : getLightColorSchemeSnapshot,
    getLightColorSchemeSnapshot,
  );
  const colorScheme =
    theme === "system"
      ? systemIsDark
        ? "dark"
        : "light"
      : getThemeConfig(theme).colorScheme;
  const scrollRef = useRef<HTMLDivElement>(null);
  const isLiveRef = useRef(isLive);
  isLiveRef.current = isLive;
  const restoreTokenRef = useRef(0);
  const suppressProgrammaticScrollUntilRef = useRef(0);
  const subscribe = useCallback(
    (listener: () => void) => cache.subscribe(listener),
    [cache],
  );
  const getSnapshot = useCallback(() => cache.getSnapshot(), [cache]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const getScrollElement = useCallback(() => scrollRef.current, []);
  const getItemKey = useCallback(
    (index: number) => snapshot.order[index] ?? index,
    [snapshot.order],
  );
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: snapshot.order.length,
    getScrollElement,
    getItemKey,
    estimateSize: estimateBlockSize,
    overscan: 4,
  });
  const previewStyle = useMemo(
    () =>
      ({
        "--editor-font-size": `${appearance.fontSize}px`,
        "--editor-line-height": appearance.lineHeight,
        "--editor-padding": `${appearance.padding}px`,
        backgroundColor: "var(--bg-primary)",
        color: "var(--text-primary)",
        fontSize: `${appearance.fontSize}px`,
        height: "100%",
        lineHeight: appearance.lineHeight,
        minHeight: 0,
        width: "100%",
      }) as CSSProperties,
    [appearance.fontSize, appearance.lineHeight, appearance.padding],
  );

  const restorePaneScroll = useCallback(() => {
    const preview = scrollRef.current;
    if (!preview) return;
    // 每次恢复都先作废上一轮跨帧定位，避免高频切换时旧任务回滚新面板的滚动位置。
    const restoreToken = restoreTokenRef.current + 1;
    restoreTokenRef.current = restoreToken;
    const state = richPaneViewStateRegistry.read(paneKey);
    const target = state.topBlockId
      ? findPreviewBlock(preview, state.topBlockId)
      : null;
    let targetIsCodeLine = false;
    const getTarget = () => {
      const block = state.topBlockId
        ? findPreviewBlock(preview, state.topBlockId)
        : null;
      const codeLineTarget =
        block && state.topCodeLine !== null
          ? createEditorCodeLineTarget(block, state.topCodeLine)
          : null;
      targetIsCodeLine = Boolean(codeLineTarget);
      return codeLineTarget ?? block;
    };
    if (target) {
      const viewportTarget = getTarget() ?? target;
      const targetOffset = targetIsCodeLine
        ? state.topCodeLineOffset
        : resolveEditorViewportTargetOffset(viewportTarget, state);
      const delta =
        viewportTarget.getBoundingClientRect().top -
        preview.getBoundingClientRect().top +
        targetOffset;
      if (Math.abs(delta) < 1) return;
      suppressProgrammaticScrollUntilRef.current = performance.now() + 250;
      scheduleStableEditorBlockScroll({
        container: preview,
        getTarget,
        getTargetOffset: (candidate) =>
          targetIsCodeLine
            ? state.topCodeLineOffset
            : resolveEditorViewportTargetOffset(candidate, state),
        shouldContinue: () => restoreTokenRef.current === restoreToken,
      });
      return;
    } else if (!state.topBlockId && preview.scrollTop === state.scrollTop) {
      return;
    }

    suppressProgrammaticScrollUntilRef.current = performance.now() + 250;
    const targetIndex = state.topBlockId
      ? snapshot.order.indexOf(state.topBlockId)
      : -1;
    if (targetIndex < 0 || !state.topBlockId) {
      preview.scrollTop = state.scrollTop;
      return;
    }

    virtualizer.scrollToIndex(targetIndex, { align: "start" });
    const alignAnchor = () => {
      suppressProgrammaticScrollUntilRef.current = performance.now() + 250;
      scheduleStableEditorBlockScroll({
        container: preview,
        getTarget,
        getTargetOffset: (candidate) =>
          targetIsCodeLine
            ? state.topCodeLineOffset
            : resolveEditorViewportTargetOffset(candidate, state),
        shouldContinue: () => restoreTokenRef.current === restoreToken,
      });
    };
    requestAnimationFrame(alignAnchor);
  }, [paneKey, snapshot.order, virtualizer]);

  useLayoutEffect(() => {
    restorePaneScroll();
    const unsubscribe = richPaneViewStateRegistry.subscribe(
      paneKey,
      restorePaneScroll,
    );
    return () => {
      restoreTokenRef.current += 1;
      unsubscribe();
    };
  }, [paneKey, restorePaneScroll]);

  useLayoutEffect(() => {
    restorePaneScroll();
  }, [isLive, restorePaneScroll]);

  const scrollIntentUntilRef = useRef(0);
  const markScrollIntent = useCallback(() => {
    // 只允许真实的用户滚动输入更新 pane 状态，忽略虚拟列表测量引起的滚动修正。
    suppressProgrammaticScrollUntilRef.current = 0;
    scrollIntentUntilRef.current = performance.now() + 300;
  }, []);
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        [
          "ArrowDown",
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "End",
          "Home",
          "PageDown",
          "PageUp",
          " ",
        ].includes(event.key)
      ) {
        markScrollIntent();
      }
    },
    [markScrollIntent],
  );

  const handleScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      if (isLiveRef.current) return;
      if (
        suppressProgrammaticScrollUntilRef.current > 0 &&
        performance.now() <= suppressProgrammaticScrollUntilRef.current
      ) {
        return;
      }
      const scrollTop = event.currentTarget.scrollTop;
      if (performance.now() > scrollIntentUntilRef.current) return;
      if (richPaneViewStateRegistry.read(paneKey).scrollTop === scrollTop) {
        return;
      }
      richPaneViewStateRegistry.patch(paneKey, {
        scrollTop,
        ...readPreviewViewportAnchor(event.currentTarget),
      });
    },
    [paneKey],
  );
  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button > 0) return;
      const preview = event.currentTarget;
      const bounds = preview.getBoundingClientRect();
      const isVerticalScrollbar =
        preview.offsetWidth > preview.clientWidth &&
        event.clientX >= bounds.left + preview.clientWidth;
      const isHorizontalScrollbar =
        preview.offsetHeight > preview.clientHeight &&
        event.clientY >= bounds.top + preview.clientHeight;
      const isTableGutter =
        event.target instanceof HTMLElement &&
        event.target.classList.contains("tableWrapper");
      if (isVerticalScrollbar || isHorizontalScrollbar || isTableGutter) {
        markScrollIntent();
        return;
      }
      // 阻止浏览器随后把焦点放回即将隐藏的预览层，避免真实编辑器先聚焦再失焦并重复整树布局。
      event.preventDefault();
      onActivate(resolvePointerAnchor(event));
    },
    [markScrollIntent, onActivate],
  );

  return (
    <div
      aria-label="富文本预览"
      aria-multiline="true"
      aria-readonly="true"
      className="rich-virtual-preview bn-root"
      data-color-scheme={colorScheme}
      data-testid="virtual-rich-preview"
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onScroll={handleScroll}
      onScrollCapture={(event) => {
        if (!isLive && event.target !== event.currentTarget) {
          richPaneViewStateRegistry.recordTableScroll(paneKey, event.target);
        }
      }}
      onTouchStart={markScrollIntent}
      onWheel={markScrollIntent}
      ref={scrollRef}
      role="textbox"
      style={previewStyle}
      tabIndex={0}
    >
      {/* 预览层不能复用 .bn-editor；BlockNote 会把文档内所有该元素都当作可拖放编辑器。 */}
      {/* 预览必须复用 BlockNote 编辑器的默认样式基类，否则 h1、列表和代码块会回退到浏览器默认排版，激活窗格时会出现跳变。 */}
      <div className="bn-editor-preview bn-default-styles">
        <div
          style={{
            height: virtualizer.getTotalSize(),
            position: "relative",
            width: "100%",
          }}
        >
          {virtualizer.getVirtualItems().map((virtualItem) => {
            const id = snapshot.order[virtualItem.index];
            return id ? (
              <VirtualRichPreviewBlock
                cache={cache}
                isLive={isLive}
                id={id}
                index={virtualItem.index}
                key={virtualItem.key}
                measureElement={virtualizer.measureElement}
                paneKey={paneKey}
                start={virtualItem.start}
              />
            ) : null;
          })}
        </div>
      </div>
    </div>
  );
}
