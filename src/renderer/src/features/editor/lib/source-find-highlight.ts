import { sourceToTextarea } from "./source-line-endings";
import type { TextMatch } from "./find-in-file";

export function revealSourceMatch(
  textarea: HTMLTextAreaElement | null,
  source: string,
  match?: TextMatch,
) {
  if (!textarea || !match || document.activeElement === textarea) return;
  const start = sourceToTextarea(source.slice(0, match.start)).length;
  const end =
    start + sourceToTextarea(source.slice(match.start, match.end)).length;
  return revealSourceSelection(textarea, start, end);
}

// 未聚焦的 textarea 没有可靠的选区绘制或自动滚动。按相同排版测量命中，查找框保留焦点。
export function revealSourceSelection(
  textarea: HTMLTextAreaElement,
  start: number,
  end: number,
) {
  textarea.setSelectionRange(start, end);
  const mirror = document.createElement("div");
  mirror.className = textarea.className;
  mirror.setAttribute("aria-hidden", "true");
  mirror.style.cssText = textarea.style.cssText;
  const style = getComputedStyle(textarea);
  Object.assign(mirror.style, {
    position: "absolute",
    inset: "0",
    overflow: "hidden",
    pointerEvents: "none",
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
    tabSize: style.tabSize,
    color: "transparent",
  });
  const hit = document.createElement("span");
  hit.dataset.sourceFindHighlight = "true";
  hit.style.backgroundColor =
    "color-mix(in srgb, var(--accent-color) 40%, transparent)";
  hit.textContent = textarea.value.slice(start, end);
  mirror.append(
    textarea.value.slice(0, start),
    hit,
    textarea.value.slice(end),
    "\u200b",
  );
  textarea.after(mirror);
  const syncScroll = () => {
    mirror.scrollTop = textarea.scrollTop;
    mirror.scrollLeft = textarea.scrollLeft;
  };
  const syncSize = () => {
    mirror.style.width = textarea.clientWidth + "px";
    syncScroll();
  };
  syncSize();
  const top = hit.offsetTop;
  if (
    top < textarea.scrollTop + 80 ||
    top + hit.offsetHeight > textarea.scrollTop + textarea.clientHeight
  ) {
    textarea.scrollTop = Math.max(0, top - textarea.clientHeight / 2);
    syncScroll();
  }
  const observer =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(syncSize)
      : undefined;
  observer?.observe(textarea);
  const clear = () => {
    observer?.disconnect();
    textarea.removeEventListener("scroll", syncScroll);
    textarea.removeEventListener("focus", clear);
    mirror.remove();
  };
  textarea.addEventListener("scroll", syncScroll);
  textarea.addEventListener("focus", clear);
  return clear;
}
