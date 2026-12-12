import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { QuickEditorWindowContent } from "@shared/types";
import { QuickEditorWindow } from "./quick-editor-window";

const gate = vi.hoisted(() => ({
  remoteReady: null as Promise<void> | null,
  rejectParseFor: null as string | null,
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
  Reflect.deleteProperty(document, "elementsFromPoint");
});

async function renderSource() {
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
  const source = { groupId: "audit-group", tabId: "audit-tab", filePath: null };
  const sync = vi.fn();
  vi.stubGlobal("electronAPI", {
    getQuickEditorCollapsed: async () => false,
    setQuickEditorCollapsed: async (collapsed: boolean) => collapsed,
    onQuickEditorInitialContent: (
      callback: (content: QuickEditorWindowContent) => void,
    ) => {
      callback({ content: "INITIAL", source });
      return () => {};
    },
    onQuickEditorContentUpdated: (callback: typeof receive) => {
      receive = callback;
      return () => {};
    },
    updateDirtyState: vi.fn(),
    syncQuickEditorContent: sync,
  });
  render(<QuickEditorWindow />);
  await screen.findByText("INITIAL");
  fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  const input = await screen.findByRole("textbox", { name: "Markdown 源码" });
  return { input, source, receive, sync };
}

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
  expect(sync).toHaveBeenLastCalledWith({ content: "REPAIRED", source });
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
  expect(sync).toHaveBeenLastCalledWith({ content: "LOCAL NEWER", source });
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
        content: "[说明](./demo.md)\n\n可见 book",
      }),
    );
    fireEvent.keyDown(find, { key: "z", metaKey: true });
    await waitFor(() =>
      expect(sync).toHaveBeenLastCalledWith({ source, content: original }),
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
    content: "Gamma Beta Gamma",
    source,
  });
});
