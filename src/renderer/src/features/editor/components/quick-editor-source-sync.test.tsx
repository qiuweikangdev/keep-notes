import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { undoDepth } from "@tiptap/pm/history";
import type { EditorView } from "@tiptap/pm/view";
import type {
  CloseSaveSnapshot,
  QuickEditorWindowContent,
} from "@shared/types";
import { QuickEditorWindow } from "./quick-editor-window";

const gate = vi.hoisted(() => ({
  remoteReady: null as Promise<void> | null,
  rejectParseFor: null as string | null,
  rejectSerialization: false,
}));
vi.mock("../lib/markdown", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/markdown")>();
  return {
    ...original,
    parseMarkdown: async (
      ...args: Parameters<typeof original.parseMarkdown>
    ) => {
      if (args[1] === "REMOTE" && gate.remoteReady) await gate.remoteReady;
      if (args[1] === gate.rejectParseFor) throw new Error("parse failed");
      return original.parseMarkdown(...args);
    },
    serializeMarkdown: async (
      ...args: Parameters<typeof original.serializeMarkdown>
    ) => {
      if (gate.rejectSerialization) throw new Error("serialization failed");
      return original.serializeMarkdown(...args);
    },
  };
});
vi.mock("./quick-editor-actions-menu", () => ({
  QuickEditorActionsMenu: (props: { onToggleEditorMode: () => void }) => (
    <button onClick={props.onToggleEditorMode}>切换模式</button>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  gate.remoteReady = null;
  gate.rejectParseFor = null;
  gate.rejectSerialization = false;
  Reflect.deleteProperty(document, "elementsFromPoint");
});

function renderQuickEditor(
  content = "INITIAL",
  source: QuickEditorWindowContent["source"] = {
    groupId: "audit-group",
    tabId: "audit-tab",
    filePath: null,
    temporaryTitle: "草稿",
  },
  strict = false,
) {
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [],
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  let receive!: (content: QuickEditorWindowContent) => void;
  let delivered = false;
  const sync = vi.fn();
  const updateDirtyState = vi.fn();
  vi.stubGlobal("electronAPI", {
    getQuickEditorCollapsed: async () => false,
    setQuickEditorCollapsed: async (collapsed: boolean) => collapsed,
    onQuickEditorInitialContent: (
      callback: (content: QuickEditorWindowContent) => void,
    ) => {
      // preload 首次订阅时会取走已缓存的消息，重新订阅不会重复投递。
      if (!delivered) callback({ content, source });
      delivered = true;
      return () => {};
    },
    onQuickEditorContentUpdated: (callback: typeof receive) => {
      receive = callback;
      return () => {};
    },
    updateDirtyState,
    syncQuickEditorContent: sync,
  });
  const editor = <QuickEditorWindow />;
  render(strict ? <StrictMode>{editor}</StrictMode> : editor);
  const bridgeWindow = window as unknown as Window & {
    __getQuickEditorContent: () => Promise<string>;
    __getNextDirtyEditor: () => Promise<CloseSaveSnapshot | null>;
  };
  // 每次调用都读取最新注册的回调，避免复用模式切换前的闭包。
  const bridge = {
    getContent: () => bridgeWindow["__getQuickEditorContent"](),
    getNextDirtyEditor: () => bridgeWindow["__getNextDirtyEditor"](),
  };
  return { source, receive, sync, updateDirtyState, bridge };
}

async function renderSource() {
  const context = renderQuickEditor();
  await screen.findByText("INITIAL");
  fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  const input = await screen.findByRole("textbox", { name: "Markdown 源码" });
  return { input, ...context };
}

it("keeps the one-shot initial draft through StrictMode effect replay", async () => {
  const { updateDirtyState, bridge } = renderQuickEditor("ONCE", null, true);
  await waitFor(() => expect(screen.getByText("ONCE")).toBeVisible());
  expect(updateDirtyState).toHaveBeenLastCalledWith(true);
  expect(await bridge.getNextDirtyEditor()).toMatchObject({
    content: "ONCE",
  });
});

it("keeps a pending initial document inert and closes with the original snapshot", async () => {
  let release!: () => void;
  gate.remoteReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { bridge, sync } = renderQuickEditor("REMOTE", undefined, true);
  const status = await screen.findByText("正在加载笔记…");
  const root = document.querySelector(".quick-editor-window__scroll");
  expect(root).toHaveAttribute("inert");
  expect(root).toHaveAttribute("aria-busy", "true");
  const editor = root?.querySelector(".ProseMirror");
  expect(editor).not.toBeVisible();
  expect(await bridge.getContent()).toBe("REMOTE");
  expect(await bridge.getNextDirtyEditor()).toMatchObject({
    content: "REMOTE",
  });
  expect(sync).not.toHaveBeenCalled();
  await act(async () => {
    release();
  });
  await waitFor(() => expect(screen.getByText("REMOTE")).toBeVisible());
  expect(status).not.toBeInTheDocument();
  expect(root).not.toHaveAttribute("inert");
  expect(root?.querySelector(".ProseMirror")).toBe(editor);
  expect(editor).toBeVisible();
  expect(editor).toHaveAttribute("contenteditable", "true");
  expect(sync).not.toHaveBeenCalled();
});

it("keeps a newer broadcast when the initial parser resolves last", async () => {
  let release!: () => void;
  gate.remoteReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { source, bridge, receive, sync } = renderQuickEditor("REMOTE");
  act(() => receive({ source, content: "NEWER", baseContent: "REMOTE" }));
  await waitFor(() => expect(screen.getByText("NEWER")).toBeVisible());
  expect(screen.queryByText("正在加载笔记…")).toBeNull();
  await act(async () => {
    release();
  });
  expect(await bridge.getContent()).toBe("NEWER");
  expect(sync).not.toHaveBeenCalled();
});

it("reports an extension edit on the initial placeholder against the real empty base", async () => {
  let release!: () => void;
  gate.remoteReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { source, bridge, sync } = renderQuickEditor("REMOTE");
  const { view } = Reflect.get(window, "ProseMirror") as { view: EditorView };
  act(() => view.dispatch(view.state.tr.insertText("LOCAL")));
  await waitFor(() =>
    expect(sync).toHaveBeenCalledWith({
      source,
      content: "LOCAL\n",
      baseContent: "",
    }),
  );
  await act(async () => {
    release();
  });
  expect(await bridge.getContent()).toBe("LOCAL\n");
  expect(screen.queryByText("正在加载笔记…")).toBeNull();
});

it("preserves an unparsed initial draft for editing, closing and retry", async () => {
  const raw = "# 原文\n\n- 原始内容\n";
  gate.rejectParseFor = raw;
  const { bridge, updateDirtyState, sync } = renderQuickEditor(raw);
  const input = await screen.findByRole("textbox", { name: "Markdown 源码" });
  expect(input).toHaveValue(raw);
  expect(screen.getByRole("alert")).toHaveTextContent("富文本加载失败");
  expect(screen.getByRole("alert")).toHaveClass("flex-wrap");
  expect(screen.getByRole("alert").parentElement).toHaveClass(
    "max-h-[35%]",
    "overflow-y-auto",
  );
  expect(screen.getByText(/富文本加载失败/)).toHaveClass(
    "select-text",
    "[overflow-wrap:anywhere]",
  );
  expect(updateDirtyState).toHaveBeenLastCalledWith(true);
  expect(await bridge.getNextDirtyEditor()).toMatchObject({
    content: raw,
    defaultFileName: "草稿",
  });
  gate.rejectParseFor = null;
  fireEvent.click(screen.getByRole("button", { name: "重试富文本" }));
  await screen.findByText("原始内容");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(await bridge.getContent()).toBe(raw);
  expect(sync).not.toHaveBeenCalled();
  const view = (Reflect.get(window, "ProseMirror") as { view: EditorView })
    .view;
  expect(undoDepth(view.state)).toBe(0);
});

it("shows a failed live snapshot instead of the previous document and keeps the linked file", async () => {
  const linked = { groupId: "g", tabId: "t", filePath: "/notes/linked.md" };
  const { bridge, receive, sync, updateDirtyState } = renderQuickEditor(
    "INITIAL",
    linked,
  );
  await screen.findByText("INITIAL");
  gate.rejectSerialization = true;
  act(() => receive({ content: "# REMOTE\n", source: linked }));
  const input = await screen.findByRole("textbox", { name: "Markdown 源码" });
  expect(input).toHaveValue("# REMOTE\n");
  expect(screen.getByRole("alert")).toHaveTextContent("富文本加载失败");
  expect(await bridge.getContent()).toBe("# REMOTE\n");
  expect(updateDirtyState).toHaveBeenLastCalledWith(false);
  expect(await bridge.getNextDirtyEditor()).toBeNull();
  expect(sync).not.toHaveBeenCalled();
  gate.rejectSerialization = false;
  fireEvent.change(input, { target: { value: "LOCAL" } });
  expect(sync).toHaveBeenLastCalledWith({
    baseContent: "# REMOTE\n",
    content: "LOCAL",
    source: linked,
  });
});

it("exposes the incoming snapshot while parsing and ignores a stale failure after typing in rich text", async () => {
  let release!: () => void;
  gate.remoteReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  gate.rejectParseFor = "REMOTE";
  const { bridge } = renderQuickEditor("REMOTE", null);
  expect(await bridge.getContent()).toBe("REMOTE");
  const view = (Reflect.get(window, "ProseMirror") as { view: EditorView })
    .view;
  act(() => view.dispatch(view.state.tr.insertText("LOCAL")));
  await act(async () => {
    release();
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(await bridge.getContent()).toBe("LOCAL\n");
});

it("keeps source edits visible after a failed mode switch and retries the latest content", async () => {
  const { input, source, sync } = await renderSource();
  gate.rejectParseFor = "BROKEN";
  fireEvent.change(input, { target: { value: "BROKEN" } });
  fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "已保留 Markdown 源码",
  );
  expect(input).toHaveValue("BROKEN");
  fireEvent.change(input, { target: { value: "REPAIRED" } });
  expect(sync).toHaveBeenLastCalledWith({
    baseContent: "BROKEN",
    content: "REPAIRED",
    source,
  });
  fireEvent.click(screen.getByRole("button", { name: "重试富文本" }));
  await waitFor(() => expect(input).not.toBeInTheDocument());
  expect(screen.getByText("REPAIRED")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("ignores a failed mode switch after a newer source edit", async () => {
  const { input } = await renderSource();
  let release!: () => void;
  gate.remoteReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  gate.rejectParseFor = "REMOTE";
  fireEvent.change(input, { target: { value: "REMOTE" } });
  fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  fireEvent.change(input, { target: { value: "LOCAL NEWER" } });
  await act(async () => {
    release();
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input).toHaveValue("LOCAL NEWER");
});

it("retains newer source input while an older remote update is parsing", async () => {
  const { input, source, receive, sync } = await renderSource();
  let release!: () => void;
  gate.remoteReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  act(() => receive({ content: "REMOTE", source }));
  fireEvent.change(input, { target: { value: "LOCAL NEWER" } });
  expect(sync).toHaveBeenLastCalledWith({
    baseContent: "REMOTE",
    content: "LOCAL NEWER",
    source,
  });
  await act(async () => {
    release();
  });
  await waitFor(() => expect(input).not.toHaveValue("INITIAL"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(input).toHaveValue("LOCAL NEWER");
});

it("keeps hidden link targets unchanged on rich replacement and undo in a floating window", async () => {
  vi.stubGlobal("scrollBy", vi.fn());
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(0, 0, 10, 10),
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  try {
    const { input, sync, source } = await renderSource();
    const original = "[说明](./demo.md)\n\n可见 demo";
    fireEvent.change(input, { target: { value: original } });
    fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
    await screen.findByText("可见 demo");
    sync.mockClear();
    fireEvent.keyDown(screen.getByRole("main", { name: "快速编辑器" }), {
      key: "f",
      metaKey: true,
    });
    const find = screen.getByPlaceholderText("查找");
    fireEvent.change(find, { target: { value: "demo" } });
    await screen.findByText("1/1");
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    fireEvent.change(screen.getByPlaceholderText("替换"), {
      target: { value: "book" },
    });
    fireEvent.click(screen.getByRole("button", { name: "替换全部匹配" }));
    await waitFor(() =>
      expect(sync).toHaveBeenLastCalledWith({
        source,
        baseContent: original,
        content: "[说明](./demo.md)\n\n可见 book",
      }),
    );
    fireEvent.keyDown(find, { key: "z", metaKey: true });
    await waitFor(() =>
      expect(sync).toHaveBeenLastCalledWith({
        source,
        content: original,
        baseContent: "[说明](./demo.md)\n\n可见 book",
      }),
    );
  } finally {
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("keeps the floating source caret at the edited line with find open", async () => {
  const { input } = await renderSource();
  const source = input as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "A\nneedle" } });
  fireEvent.keyDown(input, { key: "f", metaKey: true });
  fireEvent.change(screen.getByPlaceholderText("查找"), {
    target: { value: "needle" },
  });
  expect(source.selectionEnd).toBe(8);
  source.focus();
  fireEvent.change(source, {
    target: { value: "Ax\nneedle", selectionStart: 2, selectionEnd: 2 },
  });
  expect([source.selectionStart, source.selectionEnd]).toEqual([2, 2]);
});

it("keeps find focused when the mode switch's delayed focus runs", async () => {
  const { input } = await renderSource();
  fireEvent.keyDown(input, { key: "f", metaKey: true });
  const search = screen.getByPlaceholderText("查找");
  await act(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
  expect(search).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
  const replace = screen.getByPlaceholderText("替换");
  replace.focus();
  fireEvent.keyDown(replace, { key: "Escape" });
  expect(input).toHaveFocus();
});

it.each(["switch to rich", "collapse and expand"])(
  "restores an open find field after title bar activation: %s",
  async (action) => {
    const { input } = await renderSource();
    fireEvent.keyDown(input, { key: "f", metaKey: true });
    const search = screen.getByPlaceholderText("查找");
    fireEvent.change(search, { target: { value: "absent" } });
    expect(search).toHaveFocus();
    if (action === "switch to rich") {
      const toggle = screen.getByRole("button", { name: "切换模式" });
      toggle.focus();
      fireEvent.click(toggle);
      await screen.findByText("INITIAL");
    } else {
      const collapse = screen.getByRole("button", { name: "折叠编辑器" });
      collapse.focus();
      fireEvent.click(collapse);
      const expand = await screen.findByRole("button", { name: "展开编辑器" });
      expand.focus();
      fireEvent.click(expand);
      await screen.findByRole("button", { name: "折叠编辑器" });
    }
    await act(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    expect(search).toHaveFocus();
    expect(search).toHaveValue("absent");
  },
);

it("ignores a stale broadcast and accepts the merged reply to the actual local base", async () => {
  const { input, source, receive } = await renderSource();
  fireEvent.change(input, { target: { value: "LOCAL" } });
  act(() => receive({ source, content: "REMOTE", baseContent: "INITIAL" }));
  expect(input).toHaveValue("LOCAL");
  act(() => receive({ source, content: "MERGED", baseContent: "LOCAL" }));
  await waitFor(() => expect(input).toHaveValue("MERGED"));
});

it("finds and replaces the current source content", async () => {
  const { input, sync, source } = await renderSource();
  fireEvent.change(input, { target: { value: "Alpha Beta Alpha" } });
  fireEvent.keyDown(input, { key: "f", metaKey: true });
  const find = screen.getByPlaceholderText("查找");
  expect(find).toBeVisible();
  fireEvent.change(find, { target: { value: "Alpha" } });
  await waitFor(() => expect(screen.getByText("1/2")).toBeVisible());
  expect((input as HTMLTextAreaElement).selectionStart).toBe(0);
  expect((input as HTMLTextAreaElement).selectionEnd).toBe(5);
  fireEvent.click(screen.getByRole("button", { name: /下一个/ }));
  await waitFor(() =>
    expect((input as HTMLTextAreaElement).selectionStart).toBe(11),
  );
  fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
  fireEvent.change(screen.getByPlaceholderText("替换"), {
    target: { value: "Gamma" },
  });
  fireEvent.click(screen.getByRole("button", { name: "替换全部匹配" }));
  await waitFor(() => expect(input).toHaveValue("Gamma Beta Gamma"));
  expect(sync).toHaveBeenLastCalledWith({
    baseContent: "Alpha Beta Alpha",
    content: "Gamma Beta Gamma",
    source,
  });
});
