import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  fireEvent,
  waitFor,
  screen,
} from "@testing-library/react";
import { createElement as h } from "react";
import { EditorView as CodeMirrorView } from "@codemirror/view";
import { foldEffect, foldedRanges } from "@codemirror/language";

import { useEditorStore } from "@/store/editor.store";
import { useElectron } from "@/hooks/use-electron";
import { mergeSplitSourceEdit } from "../lib/use-split-source-edit";
import { EditorBridge } from "@/features/editor/components/editor-bridge";
import { EditorWorkspace } from "@/features/editor/components/editor-workspace";
import { editorFindController } from "../lib/editor-find-controller";
import { RichDocumentSessionHost } from "@/features/editor/components/rich-document-session-host";
import type { RichBlockNoteRuntime } from "@/features/editor/components/blocknote-editor";
import {
  backgroundEditorSaveCoordinator,
  richDocumentSessionManager,
  editorSaveCoordinator,
  editorCache,
} from "@/features/editor/lib/editor-runtime";

const updateDirtyState = vi.fn();
const base = useEditorStore.getState().panelGroups[0].tabs[0];
const path = "session-save.md";
const initial = "x".repeat(12000);
const markers = (text: string) => text.replace(/[^AB]/g, "");
const getState = () => useEditorStore.getState();
const source = () =>
  screen.getByRole("textbox", { name: "Markdown 源码" }) as HTMLTextAreaElement;
const tick = async (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
let disk = initial;

beforeEach(() => {
  vi.clearAllMocks();
  disk = initial;
  Object.defineProperty(window, "electronAPI", {
    configurable: true,
    value: {
      updateDirtyState,
      writeFile: async (_file: string, content: string) => {
        disk = content;
      },
      watchFile: vi.fn(),
      unwatchFile: vi.fn(),
      onFileChanged: () => () => {},
    },
  });
  // jsdom 缺少的浏览器布局 API 不参与保存逻辑。
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }),
  });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => document.body,
  });
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(0, 0, 10, 10),
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 10)],
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  backgroundEditorSaveCoordinator.cancelAll();
  editorSaveCoordinator.cancel(path);
  editorCache.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function mountEditor(split = false, content = initial) {
  disk = content;
  useEditorStore.setState({
    activeGroupId: "g",
    panelGroups: [
      {
        id: "g",
        activeTabId: "t",
        direction: "horizontal",
        tabs: [
          {
            ...base,
            id: "t",
            filePath: path,
            content,
            wordCount: content.length,
            mode: "rich",
          },
        ],
      },
    ],
  });
  render(h(EditorBridge));
  render(h(EditorWorkspace, { groupId: "g", tabId: "t" }));
  if (split) {
    act(() => getState().addPanelGroup("horizontal", "g"));
    const right = getState().panelGroups[1];
    act(() => getState().setTabMode(right.id, right.activeTabId, "source"));
    render(h(EditorWorkspace, { groupId: right.id, tabId: right.activeTabId }));
    expect(source().value.length).toBe(initial.length);
  }
  render(h(RichDocumentSessionHost, { path }));
  const runtime = () =>
    richDocumentSessionManager.getRuntime(path) as RichBlockNoteRuntime;
  await waitFor(() => expect(runtime()).toBeTruthy(), { timeout: 3500 });
  // 初始化时使用正常的绘制时序，建立真实 Markdown 基线后再控制两次输入的间隔。
  const rt = runtime();
  await act(async () => {
    await rt.serializePendingChange({ reconcileSource: true });
  });
  vi.useFakeTimers();
  const live = () => rt.editor.prosemirrorState.doc.textContent;
  const enter = (suffix: string) => {
    fireEvent.keyDown(rt.surface.querySelector(".editor-rich-scroll")!, {
      key: suffix.at(-1),
    });
    act(() => {
      rt.editor.updateBlock(rt.editor.document[0], {
        content: initial + suffix,
      });
    });
    expect(live().endsWith(suffix)).toBe(true);
  };
  return { enter, live };
}

it("富文本按可见文字替换，保留同名链接目标，支持撤销与跨格式查找", async () => {
  const { live } = await mountEditor(
    false,
    "[说明](./demo.md)\n\n可见 demo\n\n**abc**def",
  );
  act(() => editorFindController.open("g", "t"));
  const search = screen.getByPlaceholderText("查找");
  fireEvent.change(search, { target: { value: "abcdef" } });
  await tick(50);
  expect(screen.getByText("1/1")).toBeInTheDocument();
  fireEvent.change(search, { target: { value: "demo" } });
  fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
  fireEvent.change(screen.getByPlaceholderText("替换"), {
    target: { value: "book" },
  });
  await tick(50);
  expect(screen.getByText("1/1")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "替换当前匹配" }));
  await tick(50);
  await tick(3500);
  expect(live()).toContain("可见 book");
  expect(disk).toContain("](./demo.md)");
  expect(disk).toContain("可见 book");
  fireEvent.keyDown(search, { key: "z", ctrlKey: true });
  await tick(50);
  await tick(3500);
  expect(live()).toContain("可见 demo");
  expect(disk).toContain("可见 demo");
  fireEvent.change(screen.getByPlaceholderText("替换"), {
    target: { value: "all" },
  });
  fireEvent.click(screen.getByRole("button", { name: "替换全部匹配" }));
  await tick(50);
  await tick(3500);
  expect(disk).toContain("](./demo.md)");
  expect(disk).toContain("可见 all");
  expect(disk).toContain("**abc**def");
});

it("折叠中的代码仍计入查找，定位时展开并保留查找框焦点", async () => {
  await mountEditor(false, "```js\nif (ok) {\n  yes()\n}\n```");
  const runtime = richDocumentSessionManager.getRuntime(path)!;
  const dom = runtime.surface.querySelector<HTMLElement>(".cm-editor")!;
  const view = CodeMirrorView.findFromDOM(dom)!;
  const doc = view.state.doc;
  view.dispatch({
    effects: foldEffect.of({ from: doc.line(1).to, to: doc.line(3).from }),
  });
  expect(foldedRanges(view.state).size).toBe(1);
  act(() => editorFindController.open("g", "t"));
  const search = screen.getByPlaceholderText("查找");
  search.focus();
  fireEvent.change(search, { target: { value: "yes" } });
  await tick(80);
  expect(screen.getByText("1/1")).toBeInTheDocument();
  expect(foldedRanges(view.state).size).toBe(0);
  expect(search).toHaveFocus();
  expect(view.state.doc).toBe(doc);
});

it("大文档第二次输入尚未保存时保留关窗保护", async () => {
  const { enter, live } = await mountEditor();
  enter("A");
  expect(updateDirtyState).toHaveBeenLastCalledWith(true);
  await tick(1200);
  enter("AB");
  await tick(650);
  expect(live().endsWith("AB")).toBe(true);
  // 旧写盘刚刚完成，第二次输入尚在序列化防抖期，主进程仍应收到未保存标记。
  expect(disk.endsWith("A")).toBe(true);
  expect(updateDirtyState).toHaveBeenLastCalledWith(true);
  await tick(1200);
  expect(disk.endsWith("AB")).toBe(true);
  expect(updateDirtyState).toHaveBeenLastCalledWith(false);
});
it("两栏修改重叠时不覆盖任一版本", () => {
  expect(mergeSplitSourceEdit("abc", "aXc", "aYc")).toBeNull();
  expect(mergeSplitSourceEdit("abc", "Axbc", "abYc")).toBe("AxbYc");
});

it("首次打开失败时保留可重试的原路径，不把它当作已打开文件", async () => {
  useEditorStore.setState({
    activeGroupId: "g",
    panelGroups: [
      {
        id: "g",
        activeTabId: "t",
        direction: "horizontal",
        tabs: [{ ...base, id: "t", mode: "source" }],
      },
    ],
  });
  const readFile = vi
    .fn()
    .mockRejectedValueOnce(new Error("临时无法读取"))
    .mockResolvedValue("重新打开");
  Object.assign(window.electronAPI, { readFile });
  const { result } = renderHook(() => useElectron());
  render(h(EditorWorkspace, { groupId: "g", tabId: "t" }));
  await act(async () => result.current.openFile(path));
  expect(screen.getByRole("alert")).toHaveTextContent(path);
  expect(getState().panelGroups[0].tabs[0].filePath).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
  await waitFor(() => expect(source().value).toBe("重新打开"));
  expect(readFile).toHaveBeenCalledTimes(2);
  expect(readFile).toHaveBeenLastCalledWith(path);
  expect(getState().panelGroups[0].tabs).toHaveLength(1);
});

it("富文本前方插入内容时跟随移动已定位的源码选区", async () => {
  await mountEditor(true);
  const runtime = richDocumentSessionManager.getRuntime(
    path,
  ) as RichBlockNoteRuntime;
  fireEvent.keyDown(runtime.surface.querySelector(".editor-rich-scroll")!, {
    key: "A",
  });
  act(() => {
    runtime.editor.updateBlock(runtime.editor.document[0], {
      content: "A" + initial,
    });
  });
  await tick(100);
  const input = source();
  act(() => {
    input.focus();
    input.setSelectionRange(100, 102);
  });
  await tick(2500);
  expect(input.value).toBe("A" + initial);
  expect([input.selectionStart, input.selectionEnd]).toEqual([101, 103]);
});

it.each([300, 1000])(
  "左侧富文本输入后 %i ms 在右侧源码编辑另一处，两处改动都应保留",
  async (delay) => {
    const { enter, live } = await mountEditor(true);
    enter("A");
    await tick(delay);
    // 右侧仅在开头增加 B，不能使左侧末尾的 A 消失。
    act(() => source().focus());
    fireEvent.change(source(), { target: { value: "B" + source().value } });
    await tick(2500);
    expect({
      rich: markers(live()),
      source: markers(source().value),
      disk: markers(disk),
    }).toEqual({ rich: "BA", source: "BA", disk: "BA" });
  },
);
