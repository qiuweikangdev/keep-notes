import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EditorView } from "@tiptap/pm/view";
import { undoDepth } from "@tiptap/pm/history";
import type {
  CloseSaveSnapshot,
  QuickEditorSaveState,
  QuickEditorWindowContent,
} from "@shared/types";
import { QuickEditorWindow } from "./quick-editor-window";

vi.mock("./quick-editor-actions-menu", () => ({
  QuickEditorActionsMenu: (props: { onToggleEditorMode: () => void }) => (
    <button onClick={props.onToggleEditorMode}>切换模式</button>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "elementsFromPoint");
});

function readCloseSnapshot() {
  const bridge = window as unknown as Window & {
    __getNextDirtyEditor: () => Promise<CloseSaveSnapshot | null>;
  };
  return bridge["__getNextDirtyEditor"]();
}

it("preserves the unsaved draft close snapshot across mode switches", async () => {
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [],
  });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const updateDirtyState = vi.fn();
  vi.stubGlobal("electronAPI", {
    getQuickEditorCollapsed: async () => false,
    onQuickEditorInitialContent: (
      callback: (value: { content: string; source: null }) => void,
    ) => {
      callback({ content: "未保存草稿", source: null });
      return () => {};
    },
    onQuickEditorContentUpdated: () => () => {},
    updateDirtyState,
    syncQuickEditorContent: vi.fn(),
  });
  render(<QuickEditorWindow />);
  await screen.findByText("未保存草稿");
  const tiptap = Reflect.get(window, "ProseMirror") as { view: EditorView };
  const richDocument = tiptap.view.state.doc;
  const historyDepth = undoDepth(tiptap.view.state);
  await waitFor(() => expect(updateDirtyState).toHaveBeenLastCalledWith(true));
  updateDirtyState.mockClear();

  fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  const source = await screen.findByRole("textbox", { name: "Markdown 源码" });
  expect(source).toHaveValue("未保存草稿");
  expect(await readCloseSnapshot()).toMatchObject({
    content: "未保存草稿",
  });
  expect(updateDirtyState).not.toHaveBeenCalledWith(false);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  });
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Markdown 源码" })).toBeNull(),
  );
  expect(tiptap.view.state.doc.eq(richDocument)).toBe(true);
  expect(undoDepth(tiptap.view.state)).toBe(historyDepth);
  fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  const updatedSource = await screen.findByRole("textbox", {
    name: "Markdown 源码",
  });

  fireEvent.change(updatedSource, { target: { value: "更新后的草稿" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  });
  await screen.findByText("更新后的草稿");
  expect(await readCloseSnapshot()).toMatchObject({
    content: "更新后的草稿",
  });
  expect(updateDirtyState).not.toHaveBeenCalledWith(false);
});

async function renderLinkedEditor() {
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [],
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  let receiveState!: (state: QuickEditorSaveState) => void;
  let receiveSource!: (
    source: NonNullable<QuickEditorWindowContent["source"]>,
  ) => void;
  const saveAs = vi.fn();
  const source = {
    groupId: "group",
    tabId: "tab",
    filePath: "/notes/draft.md",
  };
  const sync = vi.fn();
  const flush = vi.fn(async () => {});
  vi.stubGlobal("electronAPI", {
    getQuickEditorCollapsed: async () => false,
    onQuickEditorInitialContent: (
      callback: (content: QuickEditorWindowContent) => void,
    ) => {
      callback({ content: "草稿", source });
      return () => {};
    },
    onQuickEditorContentUpdated: () => () => {},
    saveQuickEditorContent: saveAs,
    onQuickEditorSourceUpdated: (callback: typeof receiveSource) => {
      receiveSource = callback;
      return () => {};
    },
    onQuickEditorSaveState: (callback: typeof receiveState) => {
      receiveState = callback;
      return () => {};
    },
    updateDirtyState: vi.fn(),
    syncQuickEditorContent: sync,
    flushQuickEditorContent: flush,
  });
  render(<QuickEditorWindow />);
  await screen.findByText("草稿");
  return { receiveSource, receiveState, saveAs, source, sync, flush };
}

it.each(["未写入的版本", ""])(
  "keeps a detached conflict eligible for close protection and Save As (%j)",
  async (content) => {
    const { receiveSource, saveAs, source } = await renderLinkedEditor();
    fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
    const input = await screen.findByRole("textbox", { name: "Markdown 源码" });
    fireEvent.change(input, { target: { value: content } });
    act(() =>
      receiveSource({
        groupId: "quick-editor",
        tabId: "copy",
        filePath: null,
        temporaryTitle: "冲突副本",
        isConflictDraft: true,
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("独立草稿");
    expect(input).toHaveValue(content);
    const saved = { ...source, filePath: "/notes/copy.md" };
    saveAs.mockResolvedValueOnce({ code: 0 }).mockResolvedValueOnce({
      code: 1,
      data: { filePath: saved.filePath, source: saved },
    });
    const saveButton = screen.getByRole("button", { name: "另存为" });
    const save = () =>
      act(async () => {
        fireEvent.click(saveButton);
      });
    await save();
    expect(await readCloseSnapshot()).toMatchObject({
      content,
      defaultFileName: "冲突副本",
    });
    await save();
    expect(saveAs).toHaveBeenLastCalledWith(content);
    expect(await readCloseSnapshot()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("shows a save failure and retries the live linked content", async () => {
  const { receiveState, source, sync, flush } = await renderLinkedEditor();
  act(() => receiveState({ filePath: source.filePath, error: "磁盘已满" }));
  expect(screen.getByRole("alert")).toHaveTextContent("磁盘已满");
  fireEvent.click(screen.getByRole("button", { name: "切换模式" }));
  const input = await screen.findByRole("textbox", { name: "Markdown 源码" });
  fireEvent.change(input, { target: { value: "最后一次修改" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "重试保存" }));
  });
  expect(sync).toHaveBeenLastCalledWith({
    source,
    content: "最后一次修改",
    baseContent: "最后一次修改",
  });
  expect(flush).toHaveBeenCalledWith(source);
  expect(screen.queryByRole("alert")).toBeNull();
});
