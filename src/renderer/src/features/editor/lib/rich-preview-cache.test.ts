import { BlockNoteEditor } from "@blocknote/core";
import type { Transaction } from "@tiptap/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RichPreviewCache } from "./rich-preview-cache";

const editorPerformanceMocks = vi.hoisted(() => ({
  measure: vi.fn(<T>(_operation: string, callback: () => T) => callback()),
}));

vi.mock("./editor-performance", () => ({
  measureEditorOperation: editorPerformanceMocks.measure,
}));

function createHarness(requestAll = true) {
  const source = BlockNoteEditor.create({
    initialContent: [
      { id: "block-a", type: "paragraph", content: "alpha" },
      { id: "block-b", type: "paragraph", content: "beta" },
    ],
  });
  const scheduled: Array<() => void> = [];
  const cancellations: Array<ReturnType<typeof vi.fn>> = [];
  const exportedIds: string[] = [];
  const exportBlocks = source.blocksToFullHTML.bind(source);
  const getBlock = vi.spyOn(source, "getBlock");
  const blocksToFullHTML = vi
    .spyOn(source, "blocksToFullHTML")
    .mockImplementation((blocks) => {
      for (const block of blocks ?? source.document) {
        if (typeof block.id === "string") exportedIds.push(block.id);
      }
      return exportBlocks(blocks);
    });
  const cache = new RichPreviewCache(source, {
    frameBudgetMs: Number.POSITIVE_INFINITY,
    schedule: (callback) => {
      const cancel = vi.fn();
      scheduled.push(callback);
      cancellations.push(cancel);
      return cancel;
    },
  });
  cache.seed(source.document);
  if (requestAll) {
    cache.requestBlocks(["block-a", "block-b"]);
    scheduled[0]();
    scheduled.length = 0;
    cancellations.length = 0;
  }
  editorPerformanceMocks.measure.mockClear();
  exportedIds.length = 0;
  getBlock.mockClear();
  blocksToFullHTML.mockClear();

  const handleTransaction = (event: { transaction: Transaction }) => {
    cache.handleTransaction(event.transaction);
  };
  // oxlint-disable-next-line eslint/no-underscore-dangle
  source._tiptapEditor.on("transaction", handleTransaction);

  return {
    source,
    cache,
    scheduled,
    cancellations,
    exportedIds,
    getBlock,
    blocksToFullHTML,
  };
}

describe("RichPreviewCache", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
    vi.unstubAllEnvs();
  });

  it("does not export unrequested blocks at load or while editing", () => {
    const { source, cache, scheduled, blocksToFullHTML } = createHarness(false);
    expect(cache.getBlockSnapshot("block-a")).toBeNull();
    expect(blocksToFullHTML).not.toHaveBeenCalled();
    source.updateBlock("block-b", { content: "offscreen" });
    scheduled[0]();
    expect(blocksToFullHTML).not.toHaveBeenCalled();
    const release = cache.requestBlocks(["block-b"]);
    scheduled[1]();
    expect(cache.getBlockSnapshot("block-b")?.html).toContain("offscreen");
    expect(blocksToFullHTML).toHaveBeenCalledOnce();
    release();
    source.updateBlock("block-b", { content: "newest" });
    scheduled[2]();
    expect(blocksToFullHTML).toHaveBeenCalledOnce();
    cache.requestBlocks(["block-b"]);
    scheduled[3]();
    expect(cache.getBlockSnapshot("block-b")?.html).toContain("newest");
    cache.destroy();
  });

  it("bounds export work per frame and cancels released requests", () => {
    const source = BlockNoteEditor.create({
      initialContent: [
        { id: "a", content: "a" },
        { id: "b", content: "b" },
        { id: "c", content: "c" },
      ],
    });
    let now = 0;
    const scheduled: Array<() => void> = [];
    const exportBlocks = source.blocksToFullHTML.bind(source);
    const exported = vi
      .spyOn(source, "blocksToFullHTML")
      .mockImplementation((blocks) => {
        now += 5;
        return exportBlocks(blocks);
      });
    const cache = new RichPreviewCache(source, {
      now: () => now,
      frameBudgetMs: 4,
      schedule: (callback) => {
        scheduled.push(callback);
        return () => {};
      },
    });
    cache.seed(source.document);
    const release = cache.requestBlocks(["a", "b", "c"]);
    scheduled[0]();
    expect(exported).toHaveBeenCalledTimes(1);
    expect(scheduled).toHaveLength(2);
    release();
    scheduled[1]();
    expect(exported).toHaveBeenCalledTimes(1);
    cache.destroy();
  });

  it("preserves literal punctuation in exported preview text", () => {
    const source = BlockNoteEditor.create({
      initialContent: [
        {
          id: "heading-symbols",
          type: "heading",
          content: "feature/qwk_0804 => google广告问题",
        },
        {
          id: "list-symbols",
          type: "bulletListItem",
          content: "保留 * 星号",
        },
      ],
    });
    const cache = new RichPreviewCache(source, {
      schedule: (callback) => {
        callback();
        return () => {};
      },
      frameBudgetMs: Infinity,
    });
    cache.seed(source.document);
    cache.requestBlocks(["heading-symbols", "list-symbols"]);
    const readText = (blockId: string) => {
      const template = document.createElement("template");
      template.innerHTML = cache.getBlockSnapshot(blockId)?.html ?? "";
      return template.content.textContent;
    };

    expect(readText("heading-symbols")).toBe(
      "feature/qwk_0804 => google广告问题",
    );
    expect(readText("list-symbols")).toBe("保留 * 星号");

    cache.destroy();
  });

  it("captures the live block DOM before a pane becomes a preview", () => {
    const { cache } = createHarness();
    const initialHtml = cache.getBlockSnapshot("block-a")?.html ?? "";
    const template = document.createElement("template");
    template.innerHTML = initialHtml;
    const liveBlock = template.content.querySelector<HTMLElement>(
      '[data-id="block-a"]',
    );
    expect(liveBlock).not.toBeNull();
    liveBlock!.setAttribute("data-prev-type", "paragraph");
    liveBlock!.setAttribute("data-prev-level", "1");
    liveBlock!.setAttribute("data-prev-index", "none");
    liveBlock!.firstElementChild?.setAttribute("data-prev-depth-change", "1");
    liveBlock!.innerHTML = `
      <div class="cm-editor cm-focused">
        <div class="cm-foldGutter"><span title="Fold line">⌄</span></div>
        <div class="cm-lineNumbers">26</div>
        <div class="cm-cursor">cursor</div>
        <div contenteditable="true">live code</div>
      </div>
    `;
    liveBlock!
      .querySelector(".cm-editor")
      ?.setAttribute("data-prev-depth-change", "1");
    const liveSurface = document.createElement("div");
    liveSurface.append(liveBlock!);
    const listener = vi.fn();
    cache.subscribeBlock("block-a", listener);

    cache.captureVisualSnapshot(liveSurface);

    const capturedHtml = cache.getBlockSnapshot("block-a")?.html ?? "";
    expect(capturedHtml).toContain('title="Fold line"');
    expect(capturedHtml).toContain("live code");
    expect(capturedHtml).toContain('contenteditable="false"');
    expect(capturedHtml).not.toContain("data-prev-");
    expect(capturedHtml).not.toContain("cm-focused");
    expect(capturedHtml).not.toContain("cm-cursor");
    expect(listener).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "finds partially visible top-level blocks without hit testing (trailing widget %s)",
    (trailing) => {
      const source = BlockNoteEditor.create({
        initialContent: Array.from({ length: 128 }, (_, index) => ({
          id: `item-${index}`,
          content: `text-${index}`,
        })),
      });
      const cache = new RichPreviewCache(source);
      cache.seed(source.document);
      const surface = document.createElement("div");
      surface.innerHTML =
        '<div class="bn-editor"><div class="bn-block-group"></div></div>';
      const group = surface.querySelector(".bn-block-group")!;
      const measure = vi.fn();
      for (const [index, { id }] of source.document.entries()) {
        const block = document.createElement("div");
        block.className = "bn-block-outer";
        block.dataset.id = id;
        if (index === 89) {
          block.innerHTML =
            '<div class="bn-block-outer" data-id="child">nested text</div>';
        }
        block.getBoundingClientRect = () => {
          measure();
          return new DOMRect(0, index * 40, 300, 40);
        };
        group.append(block);
      }
      if (trailing) {
        group.insertAdjacentHTML(
          "beforeend",
          '<div class="bn-trailing-block ProseMirror-widget"></div>',
        );
      }
      surface.getBoundingClientRect = () =>
        new DOMRect(0, 89 * 40 + 39, 300, 43);
      const hit = vi.fn(() => []);
      Object.defineProperty(document, "elementsFromPoint", {
        configurable: true,
        value: hit,
      });

      cache.captureVisualSnapshot(surface);

      expect(hit).not.toHaveBeenCalled();
      expect(measure.mock.calls.length).toBeLessThan(14);
      expect(cache.getBlockSnapshot("item-88")).toBeNull();
      expect(cache.getBlockSnapshot("item-89")?.html).toContain("nested text");
      expect(cache.getBlockSnapshot("item-90")?.html).toContain("item-90");
      expect(cache.getBlockSnapshot("item-91")?.html).toContain("item-91");
      expect(cache.getBlockSnapshot("item-92")).toBeNull();
      cache.destroy();
    },
  );

  it("preserves the outer wrapper required by heading styles during hit testing", () => {
    const { cache } = createHarness();
    const initialHtml = cache.getBlockSnapshot("block-a")?.html ?? "";
    const template = document.createElement("template");
    template.innerHTML = initialHtml;
    const liveBlockOuter = template.content.querySelector<HTMLElement>(
      '.bn-block-outer[data-id="block-a"]',
    );
    const liveBlockContent =
      liveBlockOuter?.querySelector<HTMLElement>(".bn-block-content");
    expect(liveBlockOuter).not.toBeNull();
    expect(liveBlockContent).not.toBeNull();
    liveBlockContent!.dataset.contentType = "heading";
    liveBlockContent!.innerHTML = '<h1 class="bn-inline-content">alpha</h1>';

    const liveSurface = document.createElement("div");
    // 模拟结构尚未同步的分栏，命中测试应从内层节点回到外层。
    liveSurface.innerHTML =
      '<div class="bn-editor"><div class="bn-block-group"></div></div>';
    liveSurface.querySelector(".bn-block-group")!.append(liveBlockOuter!);
    vi.spyOn(liveSurface, "getBoundingClientRect").mockReturnValue({
      bottom: 32,
      height: 32,
      left: 0,
      right: 120,
      top: 0,
      width: 120,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: vi.fn(() => [liveBlockContent!]),
    });

    cache.captureVisualSnapshot(liveSurface);

    const captured = document.createElement("template");
    captured.innerHTML = cache.getBlockSnapshot("block-a")?.html ?? "";
    const capturedOuter = captured.content.querySelector<HTMLElement>(
      '.bn-block-outer[data-id="block-a"]',
    );
    expect(capturedOuter).not.toBeNull();
    expect(
      capturedOuter?.firstElementChild?.classList.contains("bn-block"),
    ).toBe(true);
    expect(
      capturedOuter?.querySelector(
        ':scope > .bn-block > .bn-block-content[data-content-type="heading"]',
      ),
    ).not.toBeNull();
  });

  it("merges repeated block edits into one frame export", () => {
    editorPerformanceMocks.measure.mockClear();
    const {
      source,
      cache,
      scheduled,
      exportedIds,
      getBlock,
      blocksToFullHTML,
    } = createHarness();

    source.updateBlock("block-a", { content: "updated" });
    source.updateBlock("block-a", { content: "updated twice" });

    expect(scheduled).toHaveLength(1);
    expect(cache.getSnapshot().revision).toBe(0);
    expect(getBlock).not.toHaveBeenCalled();
    expect(blocksToFullHTML).not.toHaveBeenCalled();

    scheduled[0]();

    expect(editorPerformanceMocks.measure).toHaveBeenCalledOnce();
    expect(editorPerformanceMocks.measure).toHaveBeenCalledWith(
      "editor:preview-frame",
      expect.any(Function),
    );
    expect(cache.getSnapshot().revision).toBe(1);
    expect(exportedIds).toEqual(["block-a"]);
    expect(getBlock).toHaveBeenCalledTimes(1);
    expect(blocksToFullHTML).toHaveBeenCalledTimes(1);
    expect(cache.getBlockSnapshot("block-a")?.html).toContain("updated twice");
  });

  it("exports every changed block only once in the same frame", () => {
    const {
      source,
      cache,
      scheduled,
      exportedIds,
      getBlock,
      blocksToFullHTML,
    } = createHarness();

    source.updateBlock("block-a", { content: "updated" });
    source.updateBlock("block-b", { content: "changed" });
    source.updateBlock("block-a", { content: "updated twice" });
    scheduled[0]();

    expect(exportedIds).toEqual(["block-a", "block-b"]);
    expect(getBlock).toHaveBeenCalledTimes(2);
    expect(blocksToFullHTML).toHaveBeenCalledTimes(2);
    expect(cache.getBlockSnapshot("block-a")?.html).toContain("updated twice");
    expect(cache.getBlockSnapshot("block-b")?.html).toContain("changed");
  });

  it("flushes directly without a diagnostic wrapper outside development", () => {
    vi.stubEnv("DEV", false);
    editorPerformanceMocks.measure.mockClear();
    const { source, cache, scheduled } = createHarness();

    source.updateBlock("block-a", { content: "production" });
    scheduled[0]();

    expect(cache.getBlockSnapshot("block-a")?.html).toContain("production");
    expect(editorPerformanceMocks.measure).not.toHaveBeenCalled();
  });

  it("refreshes every block affected by a mark-only transaction", () => {
    const {
      source,
      cache,
      scheduled,
      exportedIds,
      getBlock,
      blocksToFullHTML,
    } = createHarness();

    // oxlint-disable-next-line eslint/no-underscore-dangle
    source._tiptapEditor.commands.selectAll();
    source.addStyles({ bold: true });

    expect(scheduled).toHaveLength(1);
    expect(cache.getSnapshot().revision).toBe(0);
    expect(getBlock).not.toHaveBeenCalled();
    expect(blocksToFullHTML).not.toHaveBeenCalled();

    scheduled[0]();

    expect(exportedIds).toEqual(["block-a", "block-b"]);
    expect(getBlock).toHaveBeenCalledTimes(2);
    expect(blocksToFullHTML).toHaveBeenCalledTimes(2);
    expect(cache.getBlockSnapshot("block-a")?.html).toContain(
      "<strong>alpha</strong>",
    );
    expect(cache.getBlockSnapshot("block-b")?.html).toContain(
      "<strong>beta</strong>",
    );
  });

  it("updates order and HTML when a block is inserted", () => {
    const { source, cache, scheduled } = createHarness();
    const documentListener = vi.fn();
    const insertedListener = vi.fn();
    cache.subscribe(documentListener);
    cache.subscribeBlock("block-c", insertedListener);

    source.insertBlocks(
      [{ id: "block-c", type: "paragraph", content: "gamma" }],
      "block-a",
      "after",
    );
    scheduled[0]();

    expect(cache.getSnapshot().order).toEqual([
      "block-a",
      "block-c",
      "block-b",
    ]);
    expect(cache.getBlockSnapshot("block-c")?.html).toContain("gamma");
    expect(insertedListener).toHaveBeenCalledOnce();
    expect(documentListener).toHaveBeenCalledOnce();
  });

  it("removes deleted HTML and only notifies the changed block", () => {
    const { source, cache, scheduled } = createHarness();
    const documentListener = vi.fn();
    const removedListener = vi.fn();
    const unchangedListener = vi.fn();
    cache.subscribe(documentListener);
    cache.subscribeBlock("block-a", removedListener);
    cache.subscribeBlock("block-b", unchangedListener);

    source.removeBlocks(["block-a"]);
    scheduled[0]();

    expect(cache.getSnapshot().order).toEqual(["block-b"]);
    expect(cache.getBlockSnapshot("block-a")).toBeNull();
    expect(removedListener).toHaveBeenCalledOnce();
    expect(unchangedListener).not.toHaveBeenCalled();
    expect(documentListener).toHaveBeenCalledOnce();
  });

  it("uses the final order when structural changes share a frame", () => {
    const { source, cache, scheduled, exportedIds } = createHarness();

    source.insertBlocks(
      [{ id: "block-c", type: "paragraph", content: "gamma" }],
      "block-a",
      "after",
    );
    source.removeBlocks(["block-b"]);
    cache.requestBlocks(["block-c"]);

    expect(scheduled).toHaveLength(1);
    scheduled[0]();

    expect(cache.getSnapshot().order).toEqual(["block-a", "block-c"]);
    expect(cache.getBlockSnapshot("block-b")).toBeNull();
    expect(cache.getBlockSnapshot("block-c")?.html).toContain("gamma");
    expect(exportedIds).toEqual(["block-c"]);
  });

  it("publishes once per frame and keeps snapshot identity until flush", () => {
    const { source, cache, scheduled } = createHarness();
    const documentListener = vi.fn();
    const changedListener = vi.fn();
    const unchangedListener = vi.fn();
    cache.subscribe(documentListener);
    cache.subscribeBlock("block-a", changedListener);
    cache.subscribeBlock("block-b", unchangedListener);
    const initialSnapshot = cache.getSnapshot();
    const initialChangedBlock = cache.getBlockSnapshot("block-a");
    const initialUnchangedBlock = cache.getBlockSnapshot("block-b");

    source.updateBlock("block-a", { content: "first" });
    expect(cache.getSnapshot()).toBe(initialSnapshot);
    expect(cache.getBlockSnapshot("block-a")).toBe(initialChangedBlock);
    expect(cache.getBlockSnapshot("block-b")).toBe(initialUnchangedBlock);
    source.updateBlock("block-a", { content: "second" });
    expect(cache.getSnapshot()).toBe(initialSnapshot);
    expect(cache.getBlockSnapshot("block-a")).toBe(initialChangedBlock);
    expect(cache.getBlockSnapshot("block-b")).toBe(initialUnchangedBlock);

    scheduled[0]();

    expect(cache.getSnapshot()).not.toBe(initialSnapshot);
    expect(cache.getBlockSnapshot("block-a")).not.toBe(initialChangedBlock);
    expect(cache.getBlockSnapshot("block-b")).toBe(initialUnchangedBlock);
    expect(documentListener).toHaveBeenCalledOnce();
    expect(changedListener).toHaveBeenCalledOnce();
    expect(unchangedListener).not.toHaveBeenCalled();
  });

  it("uses identity-safe subscription cleanup", () => {
    const { source, cache, scheduled } = createHarness();
    const listener = vi.fn();
    const unsubscribeFirst = cache.subscribe(listener);
    const unsubscribeSecond = cache.subscribe(listener);

    unsubscribeFirst();
    unsubscribeFirst();
    source.updateBlock("block-a", { content: "updated" });
    scheduled[0]();
    expect(listener).toHaveBeenCalledOnce();

    unsubscribeSecond();
    source.updateBlock("block-a", { content: "updated again" });
    scheduled[1]();
    expect(listener).toHaveBeenCalledOnce();
  });

  it("cancels pending work and clears listeners when destroyed", () => {
    const {
      source,
      cache,
      scheduled,
      cancellations,
      getBlock,
      blocksToFullHTML,
    } = createHarness();
    const documentListener = vi.fn();
    const blockListener = vi.fn();
    cache.subscribe(documentListener);
    cache.subscribeBlock("block-a", blockListener);
    const initialSnapshot = cache.getSnapshot();

    source.updateBlock("block-a", { content: "updated" });
    cache.destroy();

    expect(cancellations[0]).toHaveBeenCalledOnce();
    scheduled[0]();
    source.updateBlock("block-a", { content: "ignored" });
    expect(scheduled).toHaveLength(1);
    expect(cache.getSnapshot()).toBe(initialSnapshot);
    expect(getBlock).not.toHaveBeenCalled();
    expect(blocksToFullHTML).not.toHaveBeenCalled();
    expect(documentListener).not.toHaveBeenCalled();
    expect(blockListener).not.toHaveBeenCalled();
  });
});
