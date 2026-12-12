import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  fireEvent,
  waitFor,
  screen,
} from "@testing-library/react";
import { createElement as h } from "react";

import { useEditorStore } from "@/store/editor.store";
import { EditorBridge } from "@/features/editor/components/editor-bridge";
import { EditorWorkspace } from "@/features/editor/components/editor-workspace";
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
async function mountEditor(split = false) {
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
            content: initial,
            wordCount: initial.length,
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
