import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { closeHistory, undo, undoDepth } from "@tiptap/pm/history";
import type { EditorView } from "@tiptap/pm/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeResult, type GitFileContentResponse } from "@shared/types";
import {
  createQuickEditorImageUploader,
  hasMeaningfulQuickEditorContent,
  QuickEditorWindow,
  resolveQuickEditorMarkdown,
  uploadQuickEditorImage,
} from "./quick-editor-window";

beforeEach(() => {
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  Reflect.deleteProperty(document, "elementsFromPoint");
});

describe("quick editor content detection", () => {
  it("starts a fresh undo baseline when opening content in the quick editor", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    let receiveInitial!: (value: { content: string; source: null }) => void;
    vi.stubGlobal("electronAPI", {
      getQuickEditorCollapsed: async () => false,
      onQuickEditorInitialContent: (callback: typeof receiveInitial) => {
        receiveInitial = callback;
        callback({ content: "Initial draft", source: null });
        return () => {};
      },
      onQuickEditorContentUpdated: () => () => {},
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });
    render(createElement(QuickEditorWindow));
    await screen.findByText("Initial draft");
    const view = (Reflect.get(window, "ProseMirror") as { view: EditorView })
      .view;
    expect(undoDepth(view.state)).toBe(0);
    expect(undo(view.state, view.dispatch)).toBe(false);

    act(() => view.dispatch(closeHistory(view.state.tr.insertText("edited "))));
    expect(undoDepth(view.state)).toBe(1);
    act(() => receiveInitial({ content: "Next draft", source: null }));
    await screen.findByText("Next draft");
    expect(undoDepth(view.state)).toBe(0);
    expect(undo(view.state, view.dispatch)).toBe(false);
    expect(view.state.doc.textContent).toBe("Next draft");
  });

  it("keeps an opened actions menu focused when initial focus is delayed", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal("electronAPI", {
      getQuickEditorCollapsed: async () => false,
      onQuickEditorInitialContent: (
        callback: (value: { content: string; source: null }) => void,
      ) => {
        callback({ content: "Menu focus draft", source: null });
        return () => {};
      },
      onQuickEditorContentUpdated: () => () => {},
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });
    render(createElement(QuickEditorWindow));
    await screen.findByText("Menu focus draft");
    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    const menu = screen.getByRole("menu");
    act(() => {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(0);
    });
    expect(menu).toBeVisible();
    expect(menu.contains(document.activeElement)).toBe(true);
    await userEvent.click(screen.getByRole("menuitem", { name: "显示大纲" }));
    expect(screen.getByRole("navigation", { name: "文档大纲" })).toBeVisible();
  });
  it("treats the initial empty paragraph as clean", () => {
    expect(
      hasMeaningfulQuickEditorContent([
        { type: "paragraph", content: [], children: [] },
      ]),
    ).toBe(false);
  });

  it("detects text, nested blocks, and non-paragraph content", () => {
    expect(
      hasMeaningfulQuickEditorContent([
        { type: "paragraph", content: [{ type: "text", text: "笔记" }] },
      ]),
    ).toBe(true);
    expect(
      hasMeaningfulQuickEditorContent([
        {
          type: "paragraph",
          content: [],
          children: [{ type: "heading", content: [] }],
        },
      ]),
    ).toBe(true);
    expect(
      hasMeaningfulQuickEditorContent([{ type: "image", content: [] }]),
    ).toBe(true);
  });

  it("embeds pasted images in the quick-editor draft", async () => {
    const file = new File([Uint8Array.from([1, 2, 3])], "clip.png", {
      type: "image/png",
    });

    await expect(uploadQuickEditorImage(file)).resolves.toBe(
      "data:image/png;base64,AQID",
    );
  });

  it("moves the cursor after a pasted image instead of selecting the image", async () => {
    const setTextCursorPosition = vi.fn();
    const editor = {
      document: [
        { id: "image-1", type: "image" },
        { id: "paragraph-1", type: "paragraph" },
      ],
      getBlock: vi.fn(() => ({ id: "image-1", type: "image" })),
      insertBlocks: vi.fn(),
      setTextCursorPosition,
    };
    const uploader = createQuickEditorImageUploader(
      () => editor,
      (callback) => callback(),
    );
    const file = new File([Uint8Array.from([1, 2, 3])], "clip.png", {
      type: "image/png",
    });

    await uploader(file, "image-1");

    expect(setTextCursorPosition).toHaveBeenCalledWith("paragraph-1", "start");
  });

  it("creates a standalone BlockNote editor without an outer provider", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    const createQuickEditorWindow = vi.fn();
    const updateDirtyState = vi.fn();
    const source = {
      groupId: "group-1",
      tabId: "untitled-tab",
      filePath: null,
      temporaryTitle: "会议记录",
    };
    const saveQuickEditorContent = vi.fn(async (_content: string) => ({
      code: 1,
      data: {
        filePath: "C:\\notes\\会议记录.md",
        source: {
          ...source,
          filePath: "C:\\notes\\会议记录.md",
          temporaryTitle: null,
        },
      },
    }));
    const onQuickEditorInitialContent = vi.fn(
      (
        callback: (content: { content: string; source: typeof source }) => void,
      ) => {
        callback({ content: "222", source });
        return () => undefined;
      },
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow,
      getQuickEditorCollapsed: vi.fn(async () => false),
      setQuickEditorCollapsed: vi.fn(async (collapsed: boolean) => collapsed),
      onQuickEditorInitialContent,
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      saveQuickEditorContent,
      syncQuickEditorContent: vi.fn(),
      updateDirtyState,
    });

    render(createElement(QuickEditorWindow));

    expect(
      screen.getByRole("main", { name: "快速编辑器" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("222")).toBeInTheDocument();
    await waitFor(() => {
      expect(updateDirtyState).toHaveBeenLastCalledWith(true);
    });

    expect(
      screen.getByRole("button", { name: "更多操作" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "新建浮动窗口" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "返回主窗口" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "关闭浮动窗口" }),
    ).not.toBeInTheDocument();

    const user = userEvent.setup();
    const richEditor = screen.getByRole("textbox");
    richEditor.focus();
    fireEvent.keyDown(richEditor, { ctrlKey: true, key: "3" });
    expect(
      await screen.findByRole("heading", { level: 3, name: "222" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "保存" }));
    await waitFor(() => {
      expect(saveQuickEditorContent).toHaveBeenCalledOnce();
      expect(saveQuickEditorContent.mock.calls[0]?.[0]).toContain("222");
    });

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(
      screen.queryByRole("menuitem", { name: "保存" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "显示大纲" }));
    expect(
      screen.getByRole("navigation", { name: "文档大纲" }),
    ).toBeInTheDocument();

    fireEvent.pointerDown(screen.getByRole("textbox"));
    expect(
      screen.queryByRole("navigation", { name: "文档大纲" }),
    ).not.toBeInTheDocument();
    expect(createQuickEditorWindow).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "显示大纲" }));
    fireEvent.keyDown(screen.getByRole("main", { name: "快速编辑器" }), {
      key: "Escape",
    });
    expect(
      screen.queryByRole("navigation", { name: "文档大纲" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到源码模式" }));
    expect(
      await screen.findByRole("textbox", { name: "Markdown 源码" }),
    ).toHaveValue("### 222");

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(
      screen.getByRole("menuitem", { name: "切换到富文本模式" }),
    );
    expect(await screen.findByText("222")).toBeInTheDocument();

    const markup = `<section class="card">\n  <strong>浮窗源码</strong>\n</section>`;
    const floatingRichEditor = screen.getByRole("textbox");
    vi.stubGlobal("ClipboardEvent", Event);
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
    floatingRichEditor.focus();
    fireEvent.paste(floatingRichEditor, {
      clipboardData: {
        getData: (type: string) =>
          type === "text/plain" || type === "text/html" ? markup : "",
        types: ["text/html", "text/plain"],
      },
    });

    await waitFor(() => {
      const editorText = floatingRichEditor.textContent ?? "";
      expect(editorText.split(`<section class="card">`)).toHaveLength(2);
      expect(editorText.split(`<strong>浮窗源码</strong>`)).toHaveLength(2);
      expect(editorText.split(`</section>`)).toHaveLength(2);
    });
    expect(document.querySelector(".editor-code-block-shell")).toBeNull();

    fireEvent.paste(floatingRichEditor, {
      clipboardData: {
        getData: (type: string) =>
          type === "text/html"
            ? [
                "<h2>Floating table context</h2>",
                "<p>Keep this paragraph.</p>",
                "<ul><li>Keep this list item</li></ul>",
                "<table>",
                "<thead><tr><th>Key</th><th>英语</th></tr></thead>",
                "<tbody><tr><td>vip_unlock_short_dramas</td><td>Get VIP</td></tr></tbody>",
                "</table>",
              ].join("")
            : type === "text/plain"
              ? "Floating table context\nKeep this paragraph.\nKeep this list item\nKey\n英语\nvip_unlock_short_dramas\nGet VIP"
              : "",
        types: ["text/html", "text/plain"],
      },
    });

    await waitFor(() => {
      const table = document.querySelector('[data-content-type="table"] table');
      expect(table).toBeInTheDocument();
      expect(table?.querySelectorAll("tr")).toHaveLength(2);
      expect(table?.textContent).toContain("vip_unlock_short_dramas");
      expect(table?.textContent).toContain("Get VIP");
    });
    expect(floatingRichEditor.textContent).toContain("Floating table context");
    expect(screen.getByText("Keep this paragraph.")).toBeInTheDocument();
    expect(screen.getByText("Keep this list item")).toBeInTheDocument();

    const tableCount = document.querySelectorAll(
      '[data-content-type="table"]',
    ).length;
    fireEvent.paste(floatingRichEditor, {
      clipboardData: {
        getData: (type: string) =>
          type === "text/html"
            ? [
                "<table><tbody><tr><td>Before ",
                "<!--StartFragment--><strong>Floating cell text</strong><!--EndFragment-->",
                " after</td></tr></tbody></table>",
              ].join("")
            : type === "text/plain"
              ? "Floating cell text"
              : "",
        types: ["text/html", "text/plain"],
      },
    });

    await waitFor(() =>
      expect(floatingRichEditor.textContent).toContain("Floating cell text"),
    );
    expect(
      document.querySelectorAll('[data-content-type="table"]'),
    ).toHaveLength(tableCount);
  });

  it("renders fenced code blocks with the same parser as the panel editor", async () => {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(async () => false),
      setQuickEditorCollapsed: vi.fn(async (collapsed: boolean) => collapsed),
      onQuickEditorInitialContent: vi.fn(
        (callback: (content: { content: string; source: null }) => void) => {
          callback({
            content:
              "- 类似 React 写法\n\n  ```js\n  export default function () {\n    return <div>test</div>\n  }\n  ```",
            source: null,
          });
          return () => undefined;
        },
      ),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });

    const { container } = render(createElement(QuickEditorWindow));

    await waitFor(() => {
      expect(
        container.querySelector(".editor-code-block-shell"),
      ).toBeInTheDocument();
    });
  });

  it("uses stable container scrolling for a selected outline heading", async () => {
    vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        bottom: 0,
        height: 0,
        left: 0,
        right: 0,
        top: 0,
        width: 0,
        x: 0,
        y: 0,
        toJSON: () => undefined,
      }),
    });
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(async () => false),
      setQuickEditorCollapsed: vi.fn(async (collapsed: boolean) => collapsed),
      onQuickEditorInitialContent: vi.fn(
        (callback: (content: { content: string; source: null }) => void) => {
          callback({ content: "# Overview\n\n## Details", source: null });
          return () => undefined;
        },
      ),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });

    render(createElement(QuickEditorWindow));

    expect(await screen.findByText("Details")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "显示大纲" }));
    const pendingFrames: FrameRequestCallback[] = [];
    const requestFrame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        pendingFrames.push(callback);
        return pendingFrames.length;
      });
    const detailsBlock = screen
      .getByRole("heading", { name: "Details" })
      .closest<HTMLElement>('[data-node-type="blockOuter"]')!;
    vi.spyOn(detailsBlock, "getBoundingClientRect").mockReturnValue({
      top: 300,
      bottom: 330,
      left: 0,
      right: 500,
      width: 500,
      height: 30,
      x: 0,
      y: 300,
      toJSON: () => ({}),
    });
    await user.click(screen.getByRole("button", { name: "Details" }));

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(requestFrame).toHaveBeenCalled();
    expect(screen.getByRole("navigation", { name: "文档大纲" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Details" })).toHaveAttribute(
      "aria-current",
      "location",
    );
    const scrollContainer = detailsBlock.closest<HTMLElement>(
      ".quick-editor-window__scroll",
    )!;
    // 模拟文末无法顶对齐，以及程序定位之后延迟到达的滚动帧。
    for (let frame = 0; frame < 8; frame += 1) {
      fireEvent.scroll(scrollContainer);
      act(() => {
        const callbacks = pendingFrames.splice(0);
        callbacks.forEach((callback) => callback(frame * 16));
      });
    }
    expect(screen.getByRole("button", { name: "Details" })).toHaveAttribute(
      "aria-current",
      "location",
    );
    fireEvent.wheel(scrollContainer);
    fireEvent.scroll(scrollContainer);
    act(() => pendingFrames.splice(0).forEach((callback) => callback(160)));
    expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "location",
    );
  });

  it("refreshes the active heading on open and cancels coalesced scroll work on close", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(async () => false),
      setQuickEditorCollapsed: vi.fn(async (collapsed: boolean) => collapsed),
      onQuickEditorInitialContent: vi.fn(
        (callback: (content: { content: string; source: null }) => void) => {
          callback({ content: "# Overview\n\n## Details", source: null });
          return () => undefined;
        },
      ),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });

    const { container } = render(createElement(QuickEditorWindow));
    expect(await screen.findByText("Details")).toBeInTheDocument();
    const user = userEvent.setup();

    const scrollContainer = container.querySelector(
      ".quick-editor-window__scroll",
    );
    expect(scrollContainer).toBeInstanceOf(HTMLElement);
    if (!(scrollContainer instanceof HTMLElement)) return;
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      bottom: 500,
      height: 500,
      left: 0,
      right: 500,
      top: 0,
      width: 500,
      x: 0,
      y: 0,
      toJSON: () => undefined,
    });

    const blockElements = Array.from(
      container.querySelectorAll<HTMLElement>(
        '[data-node-type="blockOuter"][data-id]',
      ),
    );
    const overviewBlock = blockElements.find((element) =>
      element.textContent?.includes("Overview"),
    );
    const detailsBlock = blockElements.find((element) =>
      element.textContent?.includes("Details"),
    );
    expect(overviewBlock).toBeInstanceOf(HTMLElement);
    expect(detailsBlock).toBeInstanceOf(HTMLElement);
    if (!overviewBlock || !detailsBlock) return;
    vi.spyOn(overviewBlock, "getBoundingClientRect").mockReturnValue({
      bottom: 0,
      height: 30,
      left: 0,
      right: 500,
      top: -30,
      width: 500,
      x: 0,
      y: -30,
      toJSON: () => undefined,
    });
    vi.spyOn(detailsBlock, "getBoundingClientRect").mockReturnValue({
      bottom: 40,
      height: 30,
      left: 0,
      right: 500,
      top: 10,
      width: 500,
      x: 0,
      y: 10,
      toJSON: () => undefined,
    });

    const frames: FrameRequestCallback[] = [];
    const requestFrame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
    const queryAll = vi.spyOn(Element.prototype, "querySelectorAll");

    // 抽屉关闭时滚动不做大纲计算，但再次打开必须按当前视口同步活动标题。
    fireEvent.scroll(scrollContainer);
    fireEvent.scroll(scrollContainer);
    expect(requestFrame).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "显示大纲" }));

    expect(requestFrame).toHaveBeenCalled();
    act(() => frames[0]?.(0));
    expect(
      queryAll.mock.calls.filter(
        ([selector]) => selector === '[data-node-type="blockOuter"][data-id]',
      ),
    ).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Details" })).toHaveAttribute(
      "aria-current",
      "location",
    );

    requestFrame.mockClear();
    queryAll.mockClear();
    const cancelFrame = vi.spyOn(window, "cancelAnimationFrame");
    fireEvent.scroll(scrollContainer);
    fireEvent.scroll(scrollContainer);
    expect(requestFrame).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "隐藏大纲" }));
    expect(cancelFrame).toHaveBeenCalled();
  });

  it("does not rewrite unordered-list markers when linked content opens", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    const source = {
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/notes/readme.md",
    };
    const syncQuickEditorContent = vi.fn();
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(async () => false),
      setQuickEditorCollapsed: vi.fn(async (collapsed: boolean) => collapsed),
      onQuickEditorInitialContent: vi.fn(
        (
          callback: (content: {
            content: string;
            source: typeof source;
          }) => void,
        ) => {
          callback({ content: "- alpha\n- beta\n", source });
          return () => undefined;
        },
      ),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent,
      updateDirtyState: vi.fn(),
    });

    render(createElement(QuickEditorWindow));

    expect(await screen.findByText("alpha")).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    });
    expect(syncQuickEditorContent).not.toHaveBeenCalled();
  });

  it("opens search from the editor shortcut and replaces the active match", async () => {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    const source = {
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/notes/readme.md",
    };
    const openInExplorer = vi.fn();
    const syncQuickEditorContent = vi.fn();
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(async () => false),
      setQuickEditorCollapsed: vi.fn(async (collapsed: boolean) => collapsed),
      onQuickEditorInitialContent: vi.fn(
        (
          callback: (content: {
            content: string;
            source: typeof source;
          }) => void,
        ) => {
          callback({ content: "# alpha beta alpha", source });
          return () => undefined;
        },
      ),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      openInExplorer,
      syncQuickEditorContent,
      updateDirtyState: vi.fn(),
    });

    render(createElement(QuickEditorWindow));

    const editor = await screen.findByRole("main", { name: "快速编辑器" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(
      screen.getByRole("menuitem", { name: "在资源管理器中显示" }),
    );
    expect(openInExplorer).toHaveBeenCalledWith(source.filePath);

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "显示大纲" }));
    editor.focus();
    fireEvent.keyDown(editor, { key: "f", metaKey: true });

    const searchInput = screen.getByPlaceholderText("查找");
    await waitFor(() => expect(searchInput).toHaveFocus());
    fireEvent.change(searchInput, { target: { value: "alpha" } });
    expect(screen.getByText("1/2")).toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: "Enter" });
    expect(screen.getByText("2/2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    fireEvent.change(screen.getByPlaceholderText("替换"), {
      target: { value: "omega" },
    });
    fireEvent.click(screen.getByRole("button", { name: "替换当前匹配" }));

    await waitFor(() => {
      expect(syncQuickEditorContent).toHaveBeenCalledWith({
        baseContent: "# alpha beta alpha",
        content: "# alpha beta omega",
        source,
      });
    });
    expect(
      screen.getByRole("button", { name: "alpha beta omega" }),
    ).toBeVisible();
  });

  it("applies live source-tab updates without returning to the application", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    const source = {
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/notes/readme.md",
    };
    let liveContentListener:
      | ((content: { content: string; source: typeof source }) => void)
      | undefined;
    const onQuickEditorContentUpdated = vi.fn(
      (
        callback: (content: { content: string; source: typeof source }) => void,
      ) => {
        liveContentListener = callback;
        return () => undefined;
      },
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(async () => false),
      setQuickEditorCollapsed: vi.fn(async (collapsed: boolean) => collapsed),
      onQuickEditorInitialContent: vi.fn(
        (
          callback: (content: {
            content: string;
            source: typeof source;
          }) => void,
        ) => {
          callback({ content: "# Initial", source });
          return () => undefined;
        },
      ),
      onQuickEditorContentUpdated,
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });

    render(createElement(QuickEditorWindow));

    expect(await screen.findByText("Initial")).toBeInTheDocument();
    expect(onQuickEditorContentUpdated).toHaveBeenCalledOnce();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "显示大纲" }));
    expect(screen.getByRole("button", { name: "Initial" })).toBeVisible();

    act(() => {
      liveContentListener?.({ content: "# Live update", source });
    });

    expect(await screen.findByText("Live update")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Live update" })).toBeVisible();
  });

  it("collapses with a single chevron and restores editor focus", async () => {
    let resolveCollapse: ((collapsed: boolean) => void) | undefined;
    const closeQuickEditorWindow = vi.fn();
    const setQuickEditorCollapsed = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveCollapse = resolve;
          }),
      )
      .mockResolvedValueOnce(false);

    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(async () => false),
      setQuickEditorCollapsed,
      onQuickEditorInitialContent: vi.fn(
        (callback: (content: { content: string; source: null }) => void) => {
          callback({ content: "Preserved draft", source: null });
          return () => undefined;
        },
      ),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow,
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });

    render(createElement(QuickEditorWindow));

    expect(await screen.findByText("Preserved draft")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "显示大纲" }));
    expect(screen.getByRole("navigation", { name: "文档大纲" })).toBeVisible();
    const collapseButton = await screen.findByRole("button", {
      name: "折叠编辑器",
    });
    expect(collapseButton.querySelector("svg")).toHaveAttribute("width", "15");

    fireEvent.click(collapseButton);
    expect(setQuickEditorCollapsed).toHaveBeenCalledWith(true, false);
    expect(collapseButton).toBeDisabled();

    await act(async () => {
      resolveCollapse?.(true);
    });
    const expandButton = await screen.findByRole("button", {
      name: "展开编辑器",
    });
    const hiddenEditor = screen.getByRole("main", { hidden: true });
    expect(hiddenEditor).toHaveAttribute("aria-label", "快速编辑器");
    expect(hiddenEditor).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("Preserved draft")).toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "文档大纲" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "更多操作" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭浮动窗口" }));
    expect(closeQuickEditorWindow).toHaveBeenCalledOnce();

    expandButton.focus();
    fireEvent.click(expandButton);
    expect(setQuickEditorCollapsed).toHaveBeenLastCalledWith(false, false);
    await waitFor(() => {
      expect(screen.getByRole("textbox")).toHaveFocus();
    });
  });

  it("waits for collapsed-state hydration before enabling the control", async () => {
    let resolveInitialState: ((collapsed: boolean) => void) | undefined;
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveInitialState = resolve;
          }),
      ),
      setQuickEditorCollapsed: vi.fn(),
      onQuickEditorInitialContent: vi.fn(() => () => undefined),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });

    render(createElement(QuickEditorWindow));

    const collapseButton = screen.getByRole("button", {
      name: "折叠编辑器",
    });
    expect(collapseButton).toBeDisabled();

    await act(async () => {
      resolveInitialState?.(true);
    });

    expect(
      await screen.findByRole("button", { name: "展开编辑器" }),
    ).toBeEnabled();
    expect(screen.getByRole("textbox", { hidden: true })).not.toHaveFocus();
  });

  it("shows expanded content and more actions only above 200px", async () => {
    let collapsedStateListener: ((collapsed: boolean) => void) | undefined;
    let innerHeight = 38;
    vi.spyOn(window, "innerHeight", "get").mockImplementation(
      () => innerHeight,
    );
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed: vi.fn(async () => true),
      setQuickEditorCollapsed: vi.fn(),
      onQuickEditorCollapsedChanged: vi.fn(
        (callback: (collapsed: boolean) => void) => {
          collapsedStateListener = callback;
          return () => undefined;
        },
      ),
      onQuickEditorInitialContent: vi.fn(() => () => undefined),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });

    render(createElement(QuickEditorWindow));

    expect(
      await screen.findByRole("button", { name: "关闭浮动窗口" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "更多操作" }),
    ).not.toBeInTheDocument();

    act(() => {
      innerHeight = 200;
      window.dispatchEvent(new Event("resize"));
    });

    expect(screen.getByRole("main", { hidden: true })).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(screen.getByRole("button", { name: "关闭浮动窗口" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "更多操作" }),
    ).not.toBeInTheDocument();

    act(() => {
      innerHeight = 201;
      window.dispatchEvent(new Event("resize"));
      collapsedStateListener?.(false);
    });
    expect(screen.getByRole("main", { name: "快速编辑器" })).toBeVisible();
    expect(screen.getByRole("button", { name: "更多操作" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "关闭浮动窗口" }),
    ).not.toBeInTheDocument();
  });

  it("resynchronizes collapsed state after a transition request fails", async () => {
    const getQuickEditorCollapsed = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        dispatchEvent: vi.fn(),
        matches: false,
        media: query,
        onchange: null,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    );
    vi.stubGlobal("electronAPI", {
      createQuickEditorWindow: vi.fn(),
      getQuickEditorCollapsed,
      setQuickEditorCollapsed: vi.fn(async () => {
        throw new Error("collapse failed");
      }),
      onQuickEditorInitialContent: vi.fn(() => () => undefined),
      onQuickEditorContentUpdated: vi.fn(() => () => undefined),
      closeQuickEditorWindow: vi.fn(),
      returnToMainWindowFromQuickEditor: vi.fn(),
      syncQuickEditorContent: vi.fn(),
      updateDirtyState: vi.fn(),
    });

    render(createElement(QuickEditorWindow));

    const collapseButton = await screen.findByRole("button", {
      name: "折叠编辑器",
    });
    await waitFor(() => expect(collapseButton).toBeEnabled());
    fireEvent.click(collapseButton);

    expect(
      await screen.findByRole("button", { name: "展开编辑器" }),
    ).toBeEnabled();
    expect(getQuickEditorCollapsed).toHaveBeenCalledTimes(2);
  });
});

describe("quick editor discard confirmation", () => {
  const source = {
    groupId: "group-1",
    tabId: "tab-1",
    filePath: "/notes/note.md",
    repositoryRoot: "/notes",
  };
  const current = "Current note\n";
  const changed = { code: CodeResult.Success, data: "Staged note\n" };
  const unchanged = { code: CodeResult.Success, data: "Current note\r\n" };

  async function openActions(content = current) {
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    let updateSource!: (value: typeof source) => void;
    const flush = vi.fn();
    const sync = vi.fn();
    const readFile = vi.fn().mockResolvedValue(changed.data);
    vi.stubGlobal("electronAPI", {
      getQuickEditorCollapsed: async () => false,
      onQuickEditorInitialContent: (
        callback: (value: { content: string; source: typeof source }) => void,
      ) => {
        callback({ content, source });
        return () => {};
      },
      onQuickEditorSourceUpdated: (callback: typeof updateSource) => {
        updateSource = callback;
        return () => {};
      },
      onQuickEditorContentUpdated: () => () => {},
      updateDirtyState: vi.fn(),
      flushQuickEditorContent: flush,
      syncQuickEditorContent: sync,
      readFile,
    });
    const getFileHeadContent = vi
      .fn<() => Promise<GitFileContentResponse>>()
      .mockResolvedValue(changed);
    const getStatus = vi.fn();
    const discardChanges = vi
      .fn()
      .mockResolvedValue({ code: CodeResult.Success });
    vi.stubGlobal("gitAPI", {
      detect: async () => ({
        code: CodeResult.Success,
        data: { isGitRepo: true },
      }),
      getFileHeadContent,
      getStatus,
      discardChanges,
    });
    render(createElement(QuickEditorWindow));
    if (content) await screen.findByText("Current note");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    const action = await screen.findByRole("menuitem", { name: "放弃更改" });
    return {
      user,
      action,
      getFileHeadContent,
      getStatus,
      discardChanges,
      updateSource,
      flush,
      sync,
      readFile,
    };
  }

  it("shows a toast without confirmation for content matching the index", async () => {
    const { user, action, getFileHeadContent, flush } = await openActions();
    getFileHeadContent.mockResolvedValue(unchanged);
    await user.click(action);
    expect(await screen.findByText("暂无更改内容")).toBeVisible();
    expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
    expect(getFileHeadContent).toHaveBeenCalledWith(
      "/notes",
      "note.md",
      "INDEX",
    );
    expect(flush).not.toHaveBeenCalled();
  });

  it("rechecks the index on confirmation before flushing or discarding", async () => {
    const { user, action, getFileHeadContent, flush, discardChanges } =
      await openActions();
    await user.click(action);
    expect(await screen.findByText("确认放弃更改")).toBeVisible();
    expect(flush).not.toHaveBeenCalled();
    getFileHeadContent.mockResolvedValue(unchanged);
    await user.click(screen.getByRole("button", { name: "确定" }));
    expect(await screen.findByText("暂无更改内容")).toBeVisible();
    expect(getFileHeadContent).toHaveBeenCalledTimes(2);
    expect(flush).not.toHaveBeenCalled();
    expect(discardChanges).not.toHaveBeenCalled();
  });

  it("restores and syncs a changed note only after confirmation", async () => {
    const { user, action, discardChanges, flush, sync } = await openActions();
    await user.click(action);
    expect(await screen.findByText("确认放弃更改")).toBeVisible();
    expect(discardChanges).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确定" }));
    expect(await screen.findByText("Staged note")).toBeVisible();
    expect(flush).toHaveBeenCalledWith(source);
    expect(discardChanges).toHaveBeenCalledWith("/notes", "note.md");
    expect(sync).toHaveBeenCalledWith({ source, content: changed.data });
  });

  it("allows a confirmed untracked deletion without writing the note back", async () => {
    const {
      user,
      action,
      getFileHeadContent,
      getStatus,
      discardChanges,
      sync,
      readFile,
    } = await openActions();
    getFileHeadContent.mockResolvedValue({ code: CodeResult.Fail });
    getStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: { created: [], not_added: ["note.md"] },
    });
    readFile.mockRejectedValue(new Error("File removed"));
    await user.click(action);
    expect(await screen.findByText("确认放弃更改")).toBeVisible();
    expect(discardChanges).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(screen.queryByText("Current note")).not.toBeInTheDocument(),
    );
    expect(discardChanges).toHaveBeenCalledWith("/notes", "note.md");
    expect(sync).not.toHaveBeenCalled();
  });

  it("does not treat an unreadable staged addition as untracked", async () => {
    const { user, action, getFileHeadContent, getStatus } = await openActions();
    getFileHeadContent.mockResolvedValue({ code: CodeResult.Fail });
    getStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: { created: ["note.md"], not_added: [] },
    });
    await user.click(action);
    expect(await screen.findByText("无法读取 Git 更改")).toBeVisible();
    expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
  });

  it("warns that discarding an empty untracked file will delete it", async () => {
    const { user, action, getFileHeadContent, getStatus, discardChanges } =
      await openActions("");
    getFileHeadContent.mockResolvedValue({ code: CodeResult.Fail });
    getStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: { not_added: ["note.md"] },
    });
    await user.click(action);
    expect(await screen.findByText(/note\.md.*未跟踪.*删除/)).toBeVisible();
    expect(discardChanges).not.toHaveBeenCalled();
  });

  it("requires a deletion warning if a tracked file becomes untracked before confirmation", async () => {
    const { user, action, getFileHeadContent, getStatus, discardChanges } =
      await openActions();
    await user.click(action);
    await screen.findByText("确认放弃更改");
    getFileHeadContent.mockResolvedValue({ code: CodeResult.Fail });
    getStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: { not_added: ["note.md"] },
    });
    await user.click(screen.getByRole("button", { name: "确定" }));
    expect(await screen.findByText(/note\.md.*未跟踪.*删除/)).toBeVisible();
    expect(discardChanges).not.toHaveBeenCalled();
  });

  it.each(["rejected", "missing data"])(
    "stops on an invalid index response (%s)",
    async (mode) => {
      const { user, action, getFileHeadContent, discardChanges } =
        await openActions();
      if (mode === "rejected")
        getFileHeadContent.mockRejectedValue(new Error("IPC failed"));
      else getFileHeadContent.mockResolvedValue({ code: CodeResult.Success });
      await user.click(action);
      expect(await screen.findByText("无法读取 Git 更改")).toBeVisible();
      expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
      expect(discardChanges).not.toHaveBeenCalled();
    },
  );

  it("ignores an in-flight check when the linked file changes", async () => {
    const { user, action, getFileHeadContent, updateSource } =
      await openActions();
    let resolve!: (value: GitFileContentResponse) => void;
    getFileHeadContent.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await user.click(action);
    await waitFor(() => expect(getFileHeadContent).toHaveBeenCalledOnce());
    act(() => updateSource({ ...source, filePath: "/notes/other.md" }));
    await act(async () => resolve(changed));
    expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
  });
});

describe("quick editor Markdown source preservation", () => {
  it("keeps the original unordered-list markers when opening content", () => {
    const source = "- alpha\n- beta\n";
    const blockNoteBaseline = "* alpha\n* beta\n";

    expect(
      resolveQuickEditorMarkdown(source, blockNoteBaseline, blockNoteBaseline),
    ).toBe(source);
  });

  it("maps actual list edits back onto the original marker style", () => {
    expect(
      resolveQuickEditorMarkdown(
        "- alpha\n- beta\n",
        "* alpha\n* beta\n",
        "* updated\n* beta\n",
      ),
    ).toBe("- updated\n- beta\n");
  });
});
