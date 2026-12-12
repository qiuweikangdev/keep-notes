import { afterEach, describe, expect, it, vi } from "vitest";

import {
  collectEditorFindRanges,
  renderEditorFindHighlightFallback,
} from "./editor-find-highlights";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("editor-find-highlights", () => {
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
    const getMarkers = () =>
      document.querySelectorAll<HTMLElement>("[data-editor-find-highlight]");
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
