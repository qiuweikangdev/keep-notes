import { createTextMatcher, type FindTextOptions } from "./find-in-file";

const MATCH_HIGHLIGHT_NAME = "keep-notes-find-match";
const ACTIVE_HIGHLIGHT_NAME = "keep-notes-find-active-match";

interface HighlightConstructor {
  new (...ranges: Range[]): unknown;
}

interface HighlightRegistry {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
}

interface CssWithHighlights {
  highlights?: HighlightRegistry;
}

function getHighlightRegistry(): HighlightRegistry | null {
  return ((globalThis.CSS as CssWithHighlights | undefined)?.highlights ??
    null) as HighlightRegistry | null;
}

function getHighlightConstructor(): HighlightConstructor | null {
  return ((globalThis as { Highlight?: HighlightConstructor }).Highlight ??
    null) as HighlightConstructor | null;
}

function shouldSkipTextNode(node: Node): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  return Boolean(
    parent.closest(
      '[data-editor-find-ignore], [aria-hidden="true"], .cm-gutters, input, textarea, script, style, noscript',
    ),
  );
}

export function collectEditorFindRanges(
  root: HTMLElement,
  query: string,
  options: FindTextOptions,
): Range[] {
  const matchText = createTextMatcher(query, options);
  if (!matchText) return [];

  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return shouldSkipTextNode(node)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });

  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = node.nodeValue ?? "";
    for (const match of matchText(text)) {
      const range = document.createRange();
      range.setStart(node, match.start);
      range.setEnd(node, match.end);
      ranges.push(range);
    }
  }

  return ranges;
}

export function clearEditorFindHighlights() {
  const registry = getHighlightRegistry();
  registry?.delete(MATCH_HIGHLIGHT_NAME);
  registry?.delete(ACTIVE_HIGHLIGHT_NAME);
}

export function applyEditorFindHighlights(
  ranges: Range[],
  activeIndex: number,
): boolean {
  const registry = getHighlightRegistry();
  const HighlightCtor = getHighlightConstructor();
  if (!registry || !HighlightCtor) return false;

  registry.set(MATCH_HIGHLIGHT_NAME, new HighlightCtor(...ranges));
  const activeRange = ranges[activeIndex];
  if (activeRange) {
    registry.set(ACTIVE_HIGHLIGHT_NAME, new HighlightCtor(activeRange));
  } else {
    registry.delete(ACTIVE_HIGHLIGHT_NAME);
  }
  return true;
}

function observeFindBlocks(
  pane: HTMLElement | null,
  ranges: readonly (Range | undefined)[],
  scheduleRender: () => void,
) {
  if (
    !pane ||
    ranges.length < 64 ||
    typeof IntersectionObserver === "undefined"
  )
    return;

  // 只对有稳定段落边界的大批量命中做筛选。首帧和未确定可见性的布局照常测量。
  const blocks = ranges.map((range) => {
    const node = range?.commonAncestorContainer;
    const element = node instanceof Element ? node : node?.parentElement;
    const block = element?.closest(
      "p, h1, h2, h3, h4, h5, h6, .bn-inline-content",
    );
    if (block && pane.contains(block) && !element?.closest(".cm-editor, pre"))
      return block;
  });
  const hidden = new Set<Element>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting, boundingClientRect } of entries) {
        if (
          !isIntersecting &&
          boundingClientRect.width &&
          boundingClientRect.height
        )
          hidden.add(target);
        else hidden.delete(target);
      }
      scheduleRender();
    },
    { root: pane, rootMargin: "160px 0px" },
  );
  for (const block of new Set(blocks)) {
    if (block) observer.observe(block);
  }
  return {
    isHidden: (index: number) => {
      const block = blocks[index];
      return block && hidden.has(block);
    },
    disconnect: () => observer.disconnect(),
  };
}

/**
 * 以只读覆盖层绘制匹配区域，不包裹或改写 ProseMirror 的文本节点，
 * 避免触发编辑器的 DOM 同步，并绕过 Electron 对 CSS Highlight API 的绘制缺陷。
 */
export function renderEditorFindHighlightFallback(
  root: HTMLElement,
  ranges:
    | readonly (Range | undefined)[]
    | (() => readonly (Range | undefined)[]),
  activeIndex: number,
): () => void {
  const overlay = document.createElement("div");
  overlay.dataset.editorFindHighlightOverlay = "true";
  overlay.setAttribute("aria-hidden", "true");
  // 覆盖层使用视口坐标并挂到 body，避免富文本表面被移动或重排时改变绝对定位的参考系。
  document.body.append(overlay);

  const selector = ".editor-rich-scroll, .quick-editor-window__scroll";
  const pane =
    root.closest<HTMLElement>(selector) ??
    root.querySelector<HTMLElement>(selector);
  const markers: HTMLDivElement[] = [];
  let animationFrame: number | null = null;
  let disposed = false;
  const render = () => {
    animationFrame = null;
    const bounds = pane?.getBoundingClientRect();
    const leftEdge = Math.max(0, bounds?.left ?? 0);
    const rightEdge = Math.min(
      window.innerWidth,
      bounds?.right ?? window.innerWidth,
    );
    const topEdge = Math.max(0, bounds?.top ?? 0);
    const bottomEdge = Math.min(
      window.innerHeight,
      bounds?.bottom ?? window.innerHeight,
    );
    const visible: Array<{
      left: number;
      top: number;
      width: number;
      height: number;
      active: boolean;
    }> = [];
    // CodeMirror 滚动时会回收旧行。按原匹配序号读取当前节点，裁掉面板之外的所有矩形。
    const current = typeof ranges === "function" ? ranges() : ranges;
    current.forEach((range, rangeIndex) => {
      if (!range || visibility?.isHidden(rangeIndex)) return;
      for (const rect of range.getClientRects()) {
        if (!rect.width || !rect.height) continue;
        const left = Math.max(rect.left - 1, leftEdge);
        const right = Math.min(rect.right + 1, rightEdge);
        const top = Math.max(rect.top + 2, topEdge);
        const bottom = Math.min(
          rect.top + 2 + Math.max(rect.height - 4, 2),
          bottomEdge,
        );
        if (right <= left || bottom <= top) continue;
        visible.push({
          left,
          top,
          width: right - left,
          height: bottom - top,
          active: rangeIndex === activeIndex,
        });
      }
    });

    // 读取完布局再统一写入，滚动时只维护当前视口所需的高亮节点。
    while (markers.length > visible.length) markers.pop()?.remove();
    visible.forEach((rect, index) => {
      let marker = markers[index];
      if (!marker) {
        marker = document.createElement("div");
        marker.dataset.editorFindHighlight = "true";
        markers.push(marker);
        overlay.append(marker);
      }
      if (rect.active) marker.dataset.editorFindHighlightActive = "true";
      else delete marker.dataset.editorFindHighlightActive;
      marker.style.left = `${rect.left}px`;
      marker.style.top = `${rect.top}px`;
      marker.style.width = `${rect.width}px`;
      marker.style.height = `${rect.height}px`;
    });
  };
  const scheduleRender = () => {
    if (disposed || animationFrame !== null) return;
    animationFrame = requestAnimationFrame(render);
  };

  // 动态范围由 CodeMirror 按当前虚拟行生成，不缓存其节点或可见性。
  const visibility =
    typeof ranges === "function"
      ? undefined
      : observeFindBlocks(pane, ranges, scheduleRender);
  render();
  const observer =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(scheduleRender);
  if (pane) observer?.observe(pane);
  // 捕获子滚动容器的滚动，保证富文本和代码块滚动后仍与文字对齐。
  root.addEventListener("scroll", scheduleRender, true);
  window.addEventListener("resize", scheduleRender);
  window.addEventListener("scroll", scheduleRender, true);

  return () => {
    disposed = true;
    visibility?.disconnect();
    observer?.disconnect();
    root.removeEventListener("scroll", scheduleRender, true);
    window.removeEventListener("resize", scheduleRender);
    window.removeEventListener("scroll", scheduleRender, true);
    if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    overlay.remove();
  };
}

export function scrollRangeIntoView(range: Range | undefined) {
  if (!range) return;

  const parent =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  parent?.scrollIntoView({ block: "center", inline: "nearest" });
}

export function selectEditorFindRanges(ranges: Range[]) {
  if (ranges.length === 0) return;

  const selection = window.getSelection();
  if (!selection) return;

  selection.removeAllRanges();
  for (const range of ranges) {
    selection.addRange(range);
  }
  scrollRangeIntoView(ranges[0]);
}
