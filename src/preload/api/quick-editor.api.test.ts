import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../shared/constants";
import { quickEditorApi } from "./quick-editor.api";

const ipcRendererMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  send: vi.fn(),
}));

vi.mock("electron", () => ({ ipcRenderer: ipcRendererMocks }));

describe("quick editor preload collapse API", () => {
  beforeEach(() => vi.clearAllMocks());

  it("invokes the focused collapse channels", async () => {
    ipcRendererMocks.invoke
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    await expect(quickEditorApi.getQuickEditorCollapsed()).resolves.toBe(false);
    await expect(
      quickEditorApi.setQuickEditorCollapsed(true, false),
    ).resolves.toBe(true);

    expect(ipcRendererMocks.invoke).toHaveBeenNthCalledWith(
      1,
      IPC_CHANNELS.QUICK_EDITOR.GET_COLLAPSED,
    );
    expect(ipcRendererMocks.invoke).toHaveBeenNthCalledWith(
      2,
      IPC_CHANNELS.QUICK_EDITOR.SET_COLLAPSED,
      true,
      false,
    );
  });

  it("saves floating-editor content through the focused window", async () => {
    ipcRendererMocks.invoke.mockResolvedValueOnce({
      code: 1,
      data: {
        filePath: "C:\\notes\\draft.md",
        source: {
          groupId: "quick-editor",
          tabId: "window-1",
          filePath: "C:\\notes\\draft.md",
        },
      },
    });

    await expect(
      quickEditorApi.saveQuickEditorContent("# Draft"),
    ).resolves.toEqual({
      code: 1,
      data: {
        filePath: "C:\\notes\\draft.md",
        source: {
          groupId: "quick-editor",
          tabId: "window-1",
          filePath: "C:\\notes\\draft.md",
        },
      },
    });
    expect(ipcRendererMocks.invoke).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.SAVE_CONTENT,
      "# Draft",
    );
  });

  it("notifies the main process when a source tab is detached", () => {
    const source = {
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/notes/readme.md",
    };

    quickEditorApi.detachQuickEditorSource(source);

    expect(ipcRendererMocks.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.DETACH_SOURCE,
      source,
    );
  });

  it("requests current links and includes opening tabs before creation is acknowledged", () => {
    const channel = IPC_CHANNELS.QUICK_EDITOR.LINKED_TABS;
    const callback = vi.fn();
    const unsubscribe = quickEditorApi.onQuickEditorLinkedTabsChanged(callback);
    expect(ipcRendererMocks.send).toHaveBeenCalledWith(channel);
    const listener = ipcRendererMocks.on.mock.calls.find(
      ([name]) => name === channel,
    )?.[1];
    listener({}, ["old"]);
    const source = { groupId: "group-1", tabId: "new", filePath: null };
    quickEditorApi.createQuickEditorWindow({ source, content: "" });
    expect(callback).toHaveBeenLastCalledWith(["old", "new"]);
    listener({}, []);
    expect(callback).toHaveBeenLastCalledWith([]);
    unsubscribe();
    quickEditorApi.createQuickEditorWindow({ source, content: "" });
    expect(callback).toHaveBeenCalledTimes(3);
    expect(ipcRendererMocks.removeListener).toHaveBeenCalledWith(
      channel,
      listener,
    );
  });

  it("subscribes to native collapsed-state changes", () => {
    const callback = vi.fn();
    const unsubscribe = quickEditorApi.onQuickEditorCollapsedChanged(callback);
    const listener = ipcRendererMocks.on.mock.calls.find(
      ([channel]) => channel === IPC_CHANNELS.QUICK_EDITOR.COLLAPSED_CHANGED,
    )?.[1];

    expect(listener).toBeTypeOf("function");
    listener?.({}, false);
    expect(callback).toHaveBeenCalledWith(false);

    unsubscribe();
    expect(ipcRendererMocks.removeListener).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.COLLAPSED_CHANGED,
      listener,
    );
  });
});
