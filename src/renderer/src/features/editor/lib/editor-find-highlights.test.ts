import { afterEach, describe, expect, it, vi } from "vitest";

import {
  collectEditorFindRanges,
  renderEditorFindHighlightFallback,
} from "./editor-find-highlights";

const getMarkers = () =>
  document.querySelectorAll<HTMLElement>("[data-editor-find-highlight]");

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("editor-find-highlights", () => {
  it("skips DOM traversal while a regex is incomplete", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>a</p><p>b</p>";
    const walk = vi.spyOn(document, "createTreeWalker");
    expect(collectEditorFindRanges(root, "[", { useRegex: true })).toEqual([]);
    expect(walk).not.toHaveBeenCalled();
    expect(
      collectEditorFindRanges(root, "[ab]", { useRegex: true }),
    ).toHaveLength(2);
  });

  it("collects ranges from editor text and ignores the find widget", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <p>Note one</p>
      <div data-editor-find-ignore>Note widget</div>
      <div aria-hidden="true">Note hidden preview</div>
      <p>note two</p>
    `;

    const ranges = collectEditorFindRanges(root, "note", {});

    expect(ranges).toHaveLength(2);
    expect(ranges.map((range) => range.toString())).toEqual(["Note", "note"]);
  });

  it("ignores CodeMirror line-number gutters", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div class="cm-gutters"><div class="cm-gutterElement">1</div></div>
      <div class="cm-content">const value = 1</div>
    `;

    const ranges = collectEditorFindRanges(root, "1", {});

    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.toString()).toBe("1");
  });

  it("clips markers to the active scroll area and reuses them as code lines change", async () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<div class="editor-rich-scroll"><p>first</p><p>second</p></div>';
    document.body.append(root);
    const pane = root.firstElementChild!;
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(30, 50, 200, 100),
    );
    const [first] = collectEditorFindRanges(root, "first", {});
    const [second] = collectEditorFindRanges(root, "second", {});
    Object.defineProperty(first, "getClientRects", {
      value: () => [new DOMRect(55, 10, 30, 16), new DOMRect(40, 180, 30, 16)],
    });
    Object.defineProperty(second, "getClientRects", {
      value: () => [new DOMRect(22, 40, 30, 18), new DOMRect(200, 140, 70, 20)],
    });
    const read = vi.fn(() => [first, undefined, second]);
    const clear = renderEditorFindHighlightFallback(root, read, 2);
    const initial = getMarkers();
    expect(initial).toHaveLength(2);
    expect(initial[0]).toHaveStyle({
      top: "50px",
      height: "6px",
      left: "30px",
      width: "23px",
    });
    expect(initial[1]).toHaveStyle({
      top: "142px",
      height: "8px",
      left: "199px",
      width: "31px",
    });
    expect(initial[0]).toHaveAttribute(
      "data-editor-find-highlight-active",
      "true",
    );
    read.mockReturnValue([second, undefined, undefined]);
    pane.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
    expect(read).toHaveBeenCalledTimes(2);
    expect(getMarkers()[0]).toBe(initial[0]);
    expect(initial[0]).not.toHaveAttribute("data-editor-find-highlight-active");
    read.mockReturnValue([undefined]);
    pane.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
    expect(getMarkers()).toHaveLength(0);
    clear();
  });

  it("clips quick editor matches when the scroll container surrounds the editor", () => {
    const pane = document.createElement("div");
    pane.className = "quick-editor-window__scroll";
    pane.innerHTML = "<div>found</div>";
    const root = pane.firstElementChild as HTMLElement;
    document.body.append(pane);
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 50, 200, 120),
    );
    const [range] = collectEditorFindRanges(root, "found", {});
    Object.defineProperty(range, "getClientRects", {
      value: () => [new DOMRect(42, 26, 30, 16)],
    });
    const clear = renderEditorFindHighlightFallback(root, [range], 0);
    expect(document.querySelector("[data-editor-find-highlight]")).toBeNull();
    clear();
  });

  it("skips offscreen paragraph geometry on scroll and releases the visibility observer", async () => {
    const pane = document.createElement("div");
    pane.className = "editor-rich-scroll";
    pane.innerHTML =
      "<p><strong>hit</strong></p>".repeat(400) + "<span>hit</span>";
    document.body.append(pane);
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 300, 100),
    );
    const paragraphs = [...pane.querySelectorAll("p")];
    let notify!: (entries: Partial<IntersectionObserverEntry>[]) => void;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          callback: typeof notify,
          options: IntersectionObserverInit,
        ) {
          expect(options.root).toBe(pane);
          notify = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    let visibleIndex = 0;
    const ranges = collectEditorFindRanges(pane, "hit", {});
    const read = vi.fn((index: number) => [
      new DOMRect(10, visibleIndex === index ? 5 : 800, 20, 18),
    ]);
    ranges.forEach((range, index) => {
      Object.defineProperty(range, "getClientRects", {
        value: () => read(index),
      });
    });
    const cleanup = renderEditorFindHighlightFallback(pane, ranges, 202);
    // 首帧尚无相交信息，必须立即绘制。非段落布局保持逐范围测量。
    expect(read).toHaveBeenCalledTimes(401);
    expect(getMarkers()).toHaveLength(1);
    expect(observe).toHaveBeenCalledTimes(400);
    notify(
      paragraphs.map((target, index) => ({
        target,
        isIntersecting: index < 3,
        boundingClientRect: new DOMRect(0, index * 20, 300, 20),
      })),
    );
    await new Promise(requestAnimationFrame);
    read.mockClear();
    pane.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
    expect(read.mock.calls.flat()).toEqual([0, 1, 2, 400]);
    visibleIndex = 202;
    notify([
      {
        target: paragraphs[202],
        isIntersecting: true,
        boundingClientRect: new DOMRect(0, 5, 300, 20),
      },
    ]);
    await new Promise(requestAnimationFrame);
    expect(getMarkers()[0]).toHaveAttribute(
      "data-editor-find-highlight-active",
      "true",
    );
    read.mockClear();
    pane.dispatchEvent(new Event("scroll"));
    cleanup();
    expect(disconnect).toHaveBeenCalledOnce();
    notify([]);
    pane.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
    expect(read).not.toHaveBeenCalled();
    expect(getMarkers()).toHaveLength(0);
  });

  it("keeps measuring large results when intersection information is unavailable", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const pane = document.createElement("div");
    pane.className = "editor-rich-scroll";
    pane.innerHTML = "<p>hit</p>".repeat(80);
    document.body.append(pane);
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 300, 100),
    );
    const ranges = collectEditorFindRanges(pane, "hit", {});
    const read = vi.fn(() => [new DOMRect(10, 800, 20, 18)]);
    for (const range of ranges)
      Object.defineProperty(range, "getClientRects", { value: read });
    const cleanup = renderEditorFindHighlightFallback(pane, ranges, 0);
    read.mockClear();
    read.mockReturnValueOnce([new DOMRect(10, 20, 20, 18)]);
    pane.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
    expect(read).toHaveBeenCalledTimes(80);
    expect(getMarkers()).toHaveLength(1);
    cleanup();
  });

  it("renders a fallback overlay when native custom highlights are unavailable", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>Note one</p>";
    document.body.append(root);
    const [range] = collectEditorFindRanges(root, "note", {});
    expect(range).toBeDefined();
    if (!range) return;

    Object.defineProperty(range, "getClientRects", {
      configurable: true,
      value: () => [new DOMRect(32, 48, 28, 16)],
    });

    const clearFallback = renderEditorFindHighlightFallback(root, [range], 0);
    const marker = document.body.querySelector<HTMLElement>(
      "[data-editor-find-highlight]",
    );

    expect(marker).toHaveStyle({
      height: "12px",
      left: "31px",
      top: "50px",
      width: "30px",
    });
    expect(marker).toHaveAttribute("data-editor-find-highlight-active", "true");

    clearFallback();
    expect(
      document.body.querySelector("[data-editor-find-highlight-overlay]"),
    ).toBeNull();
  });
});
