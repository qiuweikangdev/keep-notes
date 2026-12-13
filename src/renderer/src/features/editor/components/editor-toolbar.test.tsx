import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorToolbar } from "./editor-toolbar";
import { DIFF_TOAST_EVENT } from "@/features/diff/lib/diff-toast";
import { useEditorStore } from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";
import { CodeResult } from "@/types";
import {
  backgroundEditorSaveCoordinator,
  editorCache,
  editorSaveCoordinator,
  registerEditorChangeFlusher,
  richDocumentSessionManager,
} from "../lib/editor-runtime";
import type { RichDocumentRuntime } from "../lib/rich-document-session-manager";

const electronMocks = vi.hoisted(() => ({
  detectGitRepo: vi.fn(),
  discardWorkingTreeFiles: vi.fn(),
  getFileHeadContent: vi.fn(),
  getGitStatus: vi.fn(),
  loadTree: vi.fn(),
  openInExplorer: vi.fn(),
}));

const diffStoreMock = vi.hoisted(() => ({
  openDiff: vi.fn(),
  closeDiff: vi.fn(),
  updateContent: vi.fn(),
}));

let unregisterRuntime: (() => void) | null = null;

vi.mock("@/hooks/use-electron", () => ({
  useElectron: () => electronMocks,
}));

vi.mock("@/store/diff.store", () => ({
  useDiffStore: (selector: (state: typeof diffStoreMock) => unknown) =>
    selector(diffStoreMock),
}));

function openActionMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "标签页操作" }), {
    key: "Enter",
    code: "Enter",
  });
}

function renderToolbar({
  onNewTab = vi.fn(),
  onSplitRight = vi.fn(),
  onSplitDown = vi.fn(),
}: {
  onNewTab?: () => void;
  onSplitRight?: () => void;
  onSplitDown?: () => void;
} = {}) {
  render(
    <EditorToolbar
      groupId="group-1"
      onNewTab={onNewTab}
      onSplitRight={onSplitRight}
      onSplitDown={onSplitDown}
    />,
  );
}

function registerDeferredRichSnapshot(path: string, latestContent: string) {
  let finishSerialization!: () => void;
  const serializationGate = new Promise<void>((resolve) => {
    finishSerialization = resolve;
  });
  const serializePendingChange = vi.fn(async () => {
    await serializationGate;
    useEditorStore.getState().syncFileContent(path, latestContent);
  });
  unregisterRuntime = richDocumentSessionManager.registerRuntime(path, {
    path,
    surface: document.createElement("div"),
    serializePendingChange,
    cancelPendingWork: vi.fn(),
    destroy: vi.fn(),
    isDirty: () => true,
    isSaving: () => false,
    isReloading: () => false,
  });
  return { finishSerialization, serializePendingChange };
}

describe("EditorToolbar diff action", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        createQuickEditorWindow: vi.fn(),
        getPlatform: vi.fn(),
        writeFile: vi.fn().mockResolvedValue(undefined),
      },
    });
    electronMocks.detectGitRepo.mockResolvedValue({
      code: CodeResult.Success,
      data: { isGitRepo: true },
    });
    electronMocks.getFileHeadContent.mockResolvedValue({
      code: CodeResult.Success,
      data: "# same",
    });
    electronMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "",
        files: [],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: [],
        deleted: [],
        renamed: [],
        staged: [],
        conflicted: [],
      },
    });
    useTreeStore.setState({
      treeRoot: { title: "notes", key: "/notes" },
    });
    useEditorStore.setState({
      activeGroupId: "group-1",
      panelGroups: [
        {
          id: "group-1",
          activeTabId: "tab-1",
          direction: "horizontal",
          tabs: [
            {
              id: "tab-1",
              filePath: "/notes/readme.md",
              pendingFilePath: null,
              temporaryTitle: "renamed-draft",
              content: "# same",
              wordCount: 2,
              isDirty: false,
              reloadKey: 0,
              mode: "rich",
              loadStatus: "ready",
              saveStatus: "clean",
              errorMessage: null,
              parseErrorMessage: null,
              scrollTop: 0,
            },
          ],
        },
      ],
    });
  });

  afterEach(() => {
    unregisterRuntime?.();
    unregisterRuntime = null;
    backgroundEditorSaveCoordinator.cancelAll();
    editorSaveCoordinator.cancel("/notes/readme.md");
    editorCache.clear();
    cleanup();
  });

  it("keeps the keyboard menu scrollable and returns visible focus to its trigger", async () => {
    renderToolbar();
    const trigger = screen.getByRole("button", { name: "标签页操作" });
    trigger.focus();
    openActionMenu();
    const menu = await screen.findByRole("menu");
    expect(menu).toHaveClass("overflow-y-auto");
    expect(menu.style.maxHeight).toBe(
      "var(--radix-dropdown-menu-content-available-height)",
    );
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveClass("focus-visible:outline");
  });

  it("shows a no-diff toast instead of opening diff when current file has no changes", async () => {
    const toastSpy = vi.fn();
    window.addEventListener(DIFF_TOAST_EVENT, toastSpy);

    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: "比较差异" }));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalled();
    });
    const toastEvent = toastSpy.mock.calls[0]?.[0] as CustomEvent<{
      message: string;
    }>;
    expect(toastEvent.detail.message).toBe("暂无差异内容");
    expect(diffStoreMock.openDiff).not.toHaveBeenCalled();

    window.removeEventListener(DIFF_TOAST_EVENT, toastSpy);
  });

  it("shows a no-change toast without confirming discard for an unchanged file", async () => {
    const toastSpy = vi.fn();
    window.addEventListener(DIFF_TOAST_EVENT, toastSpy);

    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: "放弃更改" }));
    expect(
      screen.queryByRole("button", { name: "确定" }),
    ).not.toBeInTheDocument();

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalled();
    });
    const toastEvent = toastSpy.mock.calls[0]?.[0] as CustomEvent<{
      message: string;
    }>;
    expect(toastEvent.detail.message).toBe("暂无更改内容");
    expect(
      screen.queryByRole("button", { name: "确定" }),
    ).not.toBeInTheDocument();
    expect(electronMocks.discardWorkingTreeFiles).not.toHaveBeenCalled();

    window.removeEventListener(DIFF_TOAST_EVENT, toastSpy);
  });

  it("confirms a draft and checks again if the file was restored while the dialog was open", async () => {
    electronMocks.getFileHeadContent.mockResolvedValueOnce({
      code: CodeResult.Success,
      data: "different",
    });
    renderToolbar();
    openActionMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "放弃更改" }));
    expect(await screen.findByText("确认放弃更改")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消" })).toHaveFocus();
    expect(electronMocks.discardWorkingTreeFiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "确定" }),
      ).not.toBeInTheDocument(),
    );
    expect(electronMocks.getFileHeadContent).toHaveBeenCalledTimes(2);
    expect(electronMocks.discardWorkingTreeFiles).not.toHaveBeenCalled();
  });

  it("disables actions on stale document content until the active tab finishes loading", async () => {
    useEditorStore
      .getState()
      .beginTabLoad("group-1", "tab-1", "/notes/next.md");
    renderToolbar();
    openActionMenu();
    for (const name of ["向右拆分", "向下拆分", "浮动窗口", "切换到源码模式"]) {
      expect(await screen.findByRole("menuitem", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
  });

  it("groups tab operations in the same action menu", async () => {
    const onNewTab = vi.fn();
    const onSplitRight = vi.fn();
    const onSplitDown = vi.fn();

    renderToolbar({ onNewTab, onSplitRight, onSplitDown });

    expect(
      screen.queryByRole("button", { name: "比较当前文件差异" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "放弃当前文件更改" }),
    ).not.toBeInTheDocument();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "向右拆分" }));
    expect(onSplitRight).toHaveBeenCalledTimes(1);

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "向下拆分" }));
    expect(onSplitDown).toHaveBeenCalledTimes(1);

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "新建标签页" }));
    expect(onNewTab).toHaveBeenCalledTimes(1);
  });

  it("opens the active tab content in a floating editor", async () => {
    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "浮动窗口" }));

    await waitFor(() => {
      expect(window.electronAPI.createQuickEditorWindow).toHaveBeenCalledWith({
        content: "# same",
        source: {
          groupId: "group-1",
          tabId: "tab-1",
          filePath: "/notes/readme.md",
          temporaryTitle: "renamed-draft",
          repositoryRoot: "/notes",
        },
      });
    });
  });

  it("keeps the floating window action available without an active tab", async () => {
    useEditorStore.setState({
      activeGroupId: "group-1",
      panelGroups: [
        {
          id: "group-1",
          activeTabId: "",
          direction: "horizontal",
          tabs: [],
        },
      ],
    });

    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "浮动窗口" }));

    expect(window.electronAPI.createQuickEditorWindow).toHaveBeenCalledWith();
  });

  it("opens a large document floating window with the latest rich snapshot", async () => {
    const path = "/notes/readme.md";
    const latestContent = `${"latest ".repeat(1600)}content`;
    const { finishSerialization, serializePendingChange } =
      registerDeferredRichSnapshot(path, latestContent);
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({
          ...tab,
          content: "x".repeat(10_000),
        })),
      })),
    }));
    renderToolbar();

    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "浮动窗口" }));

    await waitFor(() => expect(serializePendingChange).toHaveBeenCalledOnce());
    expect(window.electronAPI.createQuickEditorWindow).not.toHaveBeenCalled();
    finishSerialization();
    await waitFor(() => {
      expect(window.electronAPI.createQuickEditorWindow).toHaveBeenCalledWith(
        expect.objectContaining({ content: latestContent }),
      );
    });
  });

  it("compares a large document with the latest rich snapshot", async () => {
    const path = "/notes/readme.md";
    const latestContent = `${"latest diff ".repeat(1200)}content`;
    const { finishSerialization, serializePendingChange } =
      registerDeferredRichSnapshot(path, latestContent);
    electronMocks.getFileHeadContent.mockResolvedValue({
      code: CodeResult.Success,
      data: "# Head",
    });
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({
          ...tab,
          content: "x".repeat(10_000),
        })),
      })),
    }));
    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "比较差异" }));

    await waitFor(() => expect(serializePendingChange).toHaveBeenCalledOnce());
    expect(electronMocks.getFileHeadContent).not.toHaveBeenCalled();
    finishSerialization();
    await waitFor(() => {
      expect(diffStoreMock.openDiff).toHaveBeenCalledWith(
        path,
        "# Head",
        latestContent,
      );
    });
  });

  it("reveals the current file from the tab action menu", async () => {
    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "在资源管理器中显示" }),
    );

    expect(electronMocks.openInExplorer).toHaveBeenCalledWith(
      "/notes/readme.md",
    );
  });

  it("switches the current tab to Markdown source mode from the menu", async () => {
    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "切换到源码模式" }));

    await waitFor(() => {
      expect(useEditorStore.getState().panelGroups[0].tabs[0].mode).toBe(
        "source",
      );
    });
  });

  it("waits for the latest large rich snapshot before switching to source mode", async () => {
    const path = "/notes/readme.md";
    const latestContent = `${"large content ".repeat(900)}updated`;
    let finishSerialization!: () => void;
    const serializationGate = new Promise<void>((resolve) => {
      finishSerialization = resolve;
    });
    const serializePendingChange = vi.fn(async () => {
      await serializationGate;
      useEditorStore.getState().syncFileContent(path, latestContent);
      editorSaveCoordinator.schedule(path, latestContent);
    });
    const runtime: RichDocumentRuntime = {
      path,
      surface: document.createElement("div"),
      serializePendingChange,
      cancelPendingWork: vi.fn(),
      destroy: vi.fn(),
      isDirty: () => true,
      isSaving: () => false,
      isReloading: () => false,
    };
    unregisterRuntime = richDocumentSessionManager.registerRuntime(
      path,
      runtime,
    );
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({
          ...tab,
          content: "x".repeat(10_000),
          wordCount: 10_000,
        })),
      })),
    }));
    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "切换到源码模式" }));

    await waitFor(() => expect(serializePendingChange).toHaveBeenCalledOnce());
    expect(useEditorStore.getState().panelGroups[0].tabs[0].mode).toBe("rich");

    finishSerialization();
    await waitFor(() => {
      expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
        mode: "source",
        content: latestContent,
      });
      expect(window.electronAPI.writeFile).toHaveBeenCalledWith(
        path,
        latestContent,
      );
    });
  });

  it("returns to cached rich content without forcing a large-document reload", async () => {
    const path = "/notes/readme.md";
    const content = "x".repeat(10_000);
    editorCache.setBlocks(path, content, []);
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({
          ...tab,
          content,
          wordCount: content.length,
          mode: "source" as const,
        })),
      })),
    }));
    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "切换到富文本模式" }));

    await waitFor(() => {
      const tab = useEditorStore.getState().panelGroups[0].tabs[0];
      expect(tab.mode).toBe("rich");
      expect(tab.reloadKey).toBe(0);
    });
  });

  it.each(["切换到富文本模式", "浮动窗口", "比较差异"])(
    "waits for the pending source merge before %s",
    async (action) => {
      const state = useEditorStore.getState();
      state.setTabMode("group-1", "tab-1", "source");
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const flush = vi.fn(async () => {
        await gate;
        state.setTabContent("group-1", "tab-1", "# Merged");
      });
      unregisterRuntime = registerEditorChangeFlusher(
        "group-1",
        "tab-1",
        flush,
      );
      renderToolbar();
      openActionMenu();
      fireEvent.click(await screen.findByRole("menuitem", { name: action }));
      expect(flush).toHaveBeenCalledOnce();
      expect(useEditorStore.getState().panelGroups[0].tabs[0].mode).toBe(
        "source",
      );
      expect(window.electronAPI.createQuickEditorWindow).not.toHaveBeenCalled();
      expect(electronMocks.getFileHeadContent).not.toHaveBeenCalled();
      finish();
      await waitFor(() => {
        if (action === "切换到富文本模式") {
          expect(
            useEditorStore.getState().panelGroups[0].tabs[0],
          ).toMatchObject({
            mode: "rich",
            content: "# Merged",
          });
        } else if (action === "浮动窗口") {
          expect(
            window.electronAPI.createQuickEditorWindow,
          ).toHaveBeenCalledWith(
            expect.objectContaining({ content: "# Merged" }),
          );
        } else {
          expect(diffStoreMock.openDiff).toHaveBeenCalledWith(
            "/notes/readme.md",
            "# same",
            "# Merged",
          );
        }
      });
    },
  );

  it("does not switch modes on a different file loaded during a source merge", async () => {
    const state = useEditorStore.getState();
    state.setTabMode("group-1", "tab-1", "source");
    const path = "/notes/other.md";
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    unregisterRuntime = registerEditorChangeFlusher(
      "group-1",
      "tab-1",
      () => gate,
    );
    renderToolbar();
    openActionMenu();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "切换到富文本模式" }),
    );
    await act(async () => {
      state.beginTabLoad("group-1", "tab-1", path);
      state.completeTabLoad("group-1", "tab-1", path, "# Other");
      state.setTabMode("group-1", "tab-1", "source");
      finish();
      await gate;
    });
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      filePath: path,
      mode: "source",
    });
  });

  it("hides the file-manager action for an unnamed tab", async () => {
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) =>
          tab.id === group.activeTabId ? { ...tab, filePath: null } : tab,
        ),
      })),
    }));
    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();

    expect(
      screen.queryByRole("menuitem", { name: "在资源管理器中显示" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "切换到源码模式" }),
    ).toBeInTheDocument();
  });

  it("orders common actions first and git actions last", async () => {
    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "新建标签页",
      "浮动窗口",
      "在资源管理器中显示",
      "切换到源码模式",
      "向右拆分",
      "向下拆分",
      "比较差异",
      "放弃更改",
    ]);
    expect(screen.getByRole("menuitem", { name: "放弃更改" })).not.toHaveStyle({
      color: "var(--danger-color)",
    });
  });

  it("hides git actions when the current folder is not a git repository", async () => {
    electronMocks.detectGitRepo.mockResolvedValue({
      code: CodeResult.Success,
      data: { isGitRepo: false },
    });

    renderToolbar();

    await screen.findByRole("button", { name: "标签页操作" });
    openActionMenu();

    expect(
      screen.queryByRole("menuitem", { name: "比较差异" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "放弃更改" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "新建标签页",
      "浮动窗口",
      "在资源管理器中显示",
      "切换到源码模式",
      "向右拆分",
      "向下拆分",
    ]);
  });
});
