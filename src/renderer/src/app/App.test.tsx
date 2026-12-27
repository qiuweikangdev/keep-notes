import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReminderStore } from "@/store/reminder.store";
import type { Reminder, ReminderEditorRequest } from "@/types";
import type { ThemeName } from "@/config/themes";
import { editorFindController } from "@/features/editor/lib/editor-find-controller";
import {
  editorCache,
  editorSaveCoordinator,
  richDocumentSessionManager,
} from "@/features/editor/lib/editor-runtime";
import type { QuickEditorSaveState } from "@shared/types";
import {
  completeEditorViewportPreservation,
  readEditorViewportPreservation,
} from "@/features/editor/lib/editor-viewport";
import { APP_TOAST_EVENT } from "@/lib/app-toast";

let menuActionHandler: ((action: string) => void) | null = null;
type EditorStoreSnapshot = {
  panelGroups: Array<{
    id: string;
    tabs: Array<{
      id: string;
      filePath: string | null;
      content: string;
    }>;
  }>;
};
const appMocks = vi.hoisted(() => ({
  editorFilePath: "/workspace/notes/today.md" as string | null,
  editorContent: "# Previous draft",
  editorTabExists: true,
  subscribe: vi.fn((_listener: unknown) => () => undefined),
  useTheme: vi.fn(() => ({ toggleTheme: vi.fn() })),
  openQuickEditorDraft: vi.fn(),
  incrementTabReloadKey: vi.fn(),
  setActiveTab: vi.fn(),
  setTabContent: vi.fn(),
  setTabDirty: vi.fn(),
  setTabFilePath: vi.fn(),
  setFileSaveState: vi.fn(),
  syncFileContent: vi.fn(),
}));

const triggeredReminder: Reminder = {
  id: "reminder-1",
  title: "Triggered reminder",
  filePath: "/workspace/notes/today.md",
  fileName: "today.md",
  scheduledAt: "2026-06-21T09:00:00.000Z",
  repeat: "never",
  completed: false,
  createdAt: "2026-06-21T08:00:00.000Z",
  updatedAt: "2026-06-21T08:00:00.000Z",
};

vi.mock("react-resizable-panels", () => {
  const React = require("react");

  const Panel = React.forwardRef(
    (
      {
        children,
        onCollapse,
        onExpand,
        onDidMount,
      }: {
        children: React.ReactNode;
        onCollapse?: () => void;
        onExpand?: () => void;
        onDidMount?: (panel: {
          collapse: () => void;
          expand: () => void;
          isCollapsed: () => boolean;
        }) => void;
      },
      ref: React.ForwardedRef<unknown>,
    ) => {
      const [collapsed, setCollapsed] = React.useState(false);

      const panelApi = {
        collapse: () => {
          setCollapsed(true);
          onCollapse?.();
        },
        expand: () => {
          setCollapsed(false);
          onExpand?.();
        },
        isCollapsed: () => collapsed,
      };

      React.useImperativeHandle(ref, () => panelApi, [collapsed]);

      React.useEffect(() => {
        onDidMount?.(panelApi);
      }, []);

      return (
        <div data-testid="sidebar-panel" data-collapsed={collapsed}>
          {!collapsed ? children : null}
        </div>
      );
    },
  );

  return {
    Panel,
    PanelGroup: ({ children }: { children: React.ReactNode }) => (
      <div>{children}</div>
    ),
    PanelResizeHandle: () => <div />,
  };
});

vi.mock("@/pages/home", async () => {
  const { Panel: BasePanel, PanelGroup } =
    await import("react-resizable-panels");
  const Panel = BasePanel as React.ComponentType<
    React.ComponentProps<typeof BasePanel> & {
      onDidMount: (
        panel: import("react-resizable-panels").ImperativePanelHandle,
      ) => void;
    }
  >;
  const { usePanel } =
    await vi.importActual<typeof import("@/hooks/use-panel")>(
      "@/hooks/use-panel",
    );

  function MockHomePage() {
    const {
      panelRef,
      collapsed,
      toggleCollapse,
      handleCollapse,
      handleExpand,
      handleDidMount,
    } = usePanel();

    return (
      <div>
        <button onClick={toggleCollapse}>切换侧边栏按钮</button>
        <div data-testid="sidebar-state">
          {collapsed ? "collapsed" : "expanded"}
        </div>
        <PanelGroup direction="horizontal">
          <Panel
            ref={panelRef}
            id="sidebar"
            collapsible
            collapsedSize={0}
            defaultSize={25}
            minSize={15}
            onCollapse={handleCollapse}
            onExpand={handleExpand}
            onDidMount={handleDidMount}
          >
            <div>Sidebar</div>
          </Panel>
        </PanelGroup>
      </div>
    );
  }

  return { HomePage: MockHomePage };
});

vi.mock("@/features/settings", async () => {
  const { useDragResize } = await vi.importActual<
    typeof import("@/components/drag-resize-provider")
  >("@/components/drag-resize-provider");

  return {
    SettingsPage: () => {
      const { isIdle } = useDragResize();
      return (
        <div data-testid="application-dialog-provider-state">
          {String(isIdle)}
        </div>
      );
    },
  };
});

vi.mock("@/features/search", () => ({
  SearchModal: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div aria-label="Global search" role="dialog" /> : null,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: {
    Provider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  },
}));

vi.mock("@/hooks/use-electron", () => ({
  useElectron: () => ({
    openFolder: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-theme", () => ({
  useTheme: appMocks.useTheme,
}));

vi.mock("@/store/tree.store", () => ({
  useTreeStore: Object.assign(
    <T,>(selector?: (state: { treeRoot: null; treeData: never[] }) => T) => {
      const state = { treeRoot: null, treeData: [] };
      return selector ? selector(state) : state;
    },
    {
      getState: () => ({
        treeRoot: null,
        treeData: [],
        updateNodeContent: vi.fn(),
      }),
    },
  ),
}));

vi.mock("@/store/ui.store", () => ({
  useUIStore: Object.assign(
    <T,>(
      selector?: (state: {
        theme: "light";
        isSettingsOpen: boolean;
        setSettingsOpen: (open: boolean) => void;
      }) => T,
    ) => {
      const state = {
        theme: "light" as const,
        isSettingsOpen: false,
        setSettingsOpen: vi.fn(),
      };
      return selector ? selector(state) : state;
    },
    {
      setState: vi.fn(),
      getState: () => ({
        theme: "light" as const,
        isSettingsOpen: false,
        setSettingsOpen: vi.fn(),
      }),
    },
  ),
}));

vi.mock("@/store/editor.store", () => ({
  useEditorStore: Object.assign(
    <T,>(
      selector?: (state: {
        appearance: {
          codeFont: string;
          opacity: number;
          uiFont: string;
          uiFontSize: number;
        };
        filePath: string | null;
        content: string;
        panelGroups: Array<{ id: string; activeTabId: string }>;
        activeGroupId: string;
        setFilePath: (path: string | null) => void;
        resetEditor: () => void;
        removeTab: (groupId: string, tabId?: string) => void;
      }) => T,
    ) => {
      const state = {
        appearance: {
          codeFont: '"SF Mono", monospace',
          opacity: 100,
          uiFont: '"Inter", sans-serif',
          uiFontSize: 15,
        },
        filePath: null,
        content: "",
        panelGroups: [{ id: "group-1", activeTabId: "tab-1" }],
        activeGroupId: "group-1",
        setFilePath: vi.fn(),
        resetEditor: vi.fn(),
        removeTab: vi.fn(),
      };
      return selector ? selector(state) : state;
    },
    {
      getState: () => ({
        openQuickEditorDraft: appMocks.openQuickEditorDraft,
        incrementTabReloadKey: appMocks.incrementTabReloadKey,
        setActiveTab: appMocks.setActiveTab,
        setTabContent: appMocks.setTabContent,
        setTabDirty: appMocks.setTabDirty,
        setTabFilePath: appMocks.setTabFilePath,
        setFileSaveState: appMocks.setFileSaveState,
        syncFileContent: appMocks.syncFileContent,
        activeGroupId: "group-1",
        panelGroups: [
          {
            id: "group-1",
            activeTabId: appMocks.editorTabExists ? "tab-1" : "",
            tabs: appMocks.editorTabExists
              ? [
                  {
                    id: "tab-1",
                    filePath: appMocks.editorFilePath,
                    content: appMocks.editorContent,
                    isDirty:
                      appMocks.editorContent !== "" ||
                      !!appMocks.editorFilePath,
                    mode: "rich",
                  },
                ]
              : [],
          },
        ],
        setFilePath: vi.fn(),
        setDirty: vi.fn(),
      }),
      subscribe: appMocks.subscribe,
      setState: vi.fn(),
    },
  ),
}));

vi.mock("@/store/shortcuts.store", () => ({
  useShortcutsStore: Object.assign(
    <T,>(
      selector?: (state: {
        shortcuts: Array<{ id: string; keys: string[] }>;
      }) => T,
    ) => {
      const state = {
        shortcuts: [
          { id: "toggleSidebar", keys: ["CmdOrCtrl+Shift+B"] },
          { id: "toggleTheme", keys: ["CmdOrCtrl+Shift+L"] },
          { id: "openSearch", keys: ["CmdOrCtrl+P"] },
          { id: "openSearchAlt", keys: ["CmdOrCtrl+Shift+F"] },
        ],
      };
      return selector ? selector(state) : state;
    },
    {
      getState: () => ({
        shortcuts: [
          { id: "toggleSidebar", keys: ["CmdOrCtrl+Shift+B"] },
          { id: "toggleTheme", keys: ["CmdOrCtrl+Shift+L"] },
          { id: "openSearch", keys: ["CmdOrCtrl+P"] },
          { id: "openSearchAlt", keys: ["CmdOrCtrl+Shift+F"] },
        ],
      }),
    },
  ),
}));

import { App } from "./App";

function floatingEditorSnapshot(content: string) {
  return {
    panelGroups: [
      { id: "group-1", tabs: [{ id: "tab-1", filePath: null, content }] },
    ],
  };
}

describe("App shortcuts", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/");
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 1,
    });
    document.documentElement.style.removeProperty(
      "--editor-code-block-cursor-width",
    );
  });

  beforeEach(() => {
    const viewportVersion = readEditorViewportPreservation(
      "/workspace/notes/today.md",
    );
    if (viewportVersion !== null) {
      completeEditorViewportPreservation(
        "/workspace/notes/today.md",
        viewportVersion,
      );
    }
    menuActionHandler = null;
    appMocks.editorFilePath = "/workspace/notes/today.md";
    appMocks.editorContent = "# Previous draft";
    appMocks.setFileSaveState.mockClear();
    appMocks.editorTabExists = true;
    appMocks.subscribe.mockClear();
    appMocks.useTheme.mockClear();
    appMocks.openQuickEditorDraft.mockClear();
    appMocks.incrementTabReloadKey.mockClear();
    appMocks.setActiveTab.mockClear();
    appMocks.setTabContent.mockClear();
    appMocks.setTabDirty.mockClear();
    appMocks.setTabFilePath.mockClear();
    appMocks.syncFileContent.mockClear();
    useReminderStore.setState({
      reminders: [],
      isEditorOpen: false,
      editingReminderId: null,
      draftFilePath: null,
      isListOpen: false,
      triggeredReminder: null,
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        getPlatform: () => "darwin",
        getZoomFactor: vi.fn(async () => 1),
        listReminders: vi.fn(async () => []),
        onRemindersChanged: vi.fn(() => () => undefined),
        onReminderTriggered: vi.fn(() => () => undefined),
        setReminderWindowTheme: vi.fn(),
        consumeQuickEditorContent: vi.fn(async () => null),
        onQuickEditorContentImported: vi.fn(() => () => undefined),
        onQuickEditorLinkedTabsChanged: vi.fn(
          (callback: (ids: string[]) => void) => {
            callback(["tab-1"]);
            return () => undefined;
          },
        ),
        onQuickEditorContentUpdated: vi.fn(() => () => undefined),
        detachQuickEditorSource: vi.fn(),
        syncQuickEditorContent: vi.fn(),
        onMenuAction: (callback: (action: string) => void) => {
          menuActionHandler = callback;
          return () => {
            menuActionHandler = null;
          };
        },
      },
    });
  });

  it("provides drag and resize state to application-level dialogs", () => {
    render(<App />);

    expect(appMocks.useTheme).toHaveBeenCalledWith({
      transparentBackground: true,
    });
    expect(
      screen.getByTestId("application-dialog-provider-state"),
    ).toHaveTextContent("true");
  });

  it("uses rounded corners for the non-macOS application surface", () => {
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        ...window.electronAPI,
        getPlatform: () => "win32",
      },
    });

    render(<App />);

    expect(document.querySelector(".app-window-surface")).toHaveStyle({
      borderRadius: "10px",
    });
    expect(document.querySelector(".window-surface-host")).toHaveAttribute(
      "data-window-platform",
      "windows",
    );
  });

  it("applies live main application theme updates to the reminder window", () => {
    let themeChanged: ((theme: ThemeName) => void) | undefined;
    window.history.replaceState(null, "", "/?window=reminders&theme=light");
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        ...window.electronAPI,
        prewarmReminderEditorWindow: vi.fn(),
        onReminderWindowShown: vi.fn(() => () => undefined),
        onReminderWindowThemeChanged: vi.fn(
          (callback: (theme: ThemeName) => void) => {
            themeChanged = callback;
            return () => undefined;
          },
        ),
      },
    });

    render(<App />);

    expect(appMocks.useTheme).toHaveBeenCalledWith({
      transparentBackground: true,
      themeOverride: "light",
    });

    act(() => themeChanged?.("dark"));

    expect(appMocks.useTheme).toHaveBeenLastCalledWith({
      transparentBackground: true,
      themeOverride: "dark",
    });
  });

  it("applies edit requests before revealing the prewarmed reminder editor", async () => {
    let editorRequestHandler:
      | ((request: ReminderEditorRequest) => void)
      | undefined;
    const notifyReminderEditorRendererReady = vi.fn();
    const notifyReminderEditorRequestApplied = vi.fn();
    window.history.replaceState(
      null,
      "",
      "/?window=reminder-editor&theme=light",
    );
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        ...window.electronAPI,
        listReminders: vi.fn(async () => [triggeredReminder]),
        onReminderEditorRequested: vi.fn(
          (callback: (request: ReminderEditorRequest) => void) => {
            editorRequestHandler = callback;
            return () => undefined;
          },
        ),
        notifyReminderEditorRendererReady,
        notifyReminderEditorRequestApplied,
        onReminderWindowThemeChanged: vi.fn(() => () => undefined),
        resizeReminderEditorWindow: vi.fn(),
        closeReminderEditorWindow: vi.fn(),
      },
    });

    render(<App />);

    await waitFor(() => {
      expect(notifyReminderEditorRendererReady).toHaveBeenCalledOnce();
    });

    act(() => {
      editorRequestHandler?.({
        requestId: 7,
        reminderId: triggeredReminder.id,
      });
    });

    await waitFor(() => {
      expect(notifyReminderEditorRequestApplied).toHaveBeenCalledWith(7);
    });
    expect(useReminderStore.getState().editingReminderId).toBe(
      triggeredReminder.id,
    );
    expect(screen.getByLabelText("提醒标题")).toHaveValue(
      triggeredReminder.title,
    );
  });

  it("publishes the configured application theme for floating windows", () => {
    render(<App />);

    expect(window.electronAPI.setReminderWindowTheme).toHaveBeenCalledWith(
      "light",
    );
  });

  it("does not show a toast when a startup global shortcut is unavailable", async () => {
    const toastListener = vi.fn();
    window.addEventListener(APP_TOAST_EVENT, toastListener);
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        ...window.electronAPI,
        setReminderGlobalShortcut: vi.fn(async () => ({ success: false })),
        setQuickEditorGlobalShortcut: vi.fn(async () => ({ success: false })),
      },
    });

    render(<App />);

    await waitFor(() => {
      expect(window.electronAPI.setReminderGlobalShortcut).toHaveBeenCalled();
      expect(
        window.electronAPI.setQuickEditorGlobalShortcut,
      ).toHaveBeenCalled();
    });
    expect(toastListener).not.toHaveBeenCalled();
    window.removeEventListener(APP_TOAST_EVENT, toastListener);
  });

  it("consumes quick-editor content into the active unnamed tab", async () => {
    const consumeQuickEditorContent = vi.fn(async () => ({
      content: "# Quick draft\n",
      source: null,
    }));
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { ...window.electronAPI, consumeQuickEditorContent },
    });

    render(<App />);

    await waitFor(() => {
      expect(appMocks.openQuickEditorDraft).toHaveBeenCalledWith(
        "# Quick draft\n",
      );
    });
  });

  it("restores the source file tab when returning from a floating editor", async () => {
    const onQuickEditorContentImported = vi.fn(
      (
        callback: (content: {
          content: string;
          source: {
            groupId: string;
            tabId: string;
            filePath: string | null;
          } | null;
        }) => void,
      ) => {
        callback({
          content: "# Updated in floating editor",
          source: {
            groupId: "group-1",
            tabId: "tab-1",
            filePath: "/workspace/notes/today.md",
          },
        });
        return () => undefined;
      },
    );
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { ...window.electronAPI, onQuickEditorContentImported },
    });

    render(<App />);

    await waitFor(() => {
      expect(appMocks.setTabContent).toHaveBeenCalledWith(
        "group-1",
        "tab-1",
        "# Updated in floating editor",
      );
      expect(appMocks.setActiveTab).toHaveBeenCalledWith("group-1", "tab-1");
      expect(appMocks.syncFileContent).toHaveBeenCalledWith(
        "/workspace/notes/today.md",
        "# Updated in floating editor",
        "tab-1",
      );
      expect(appMocks.incrementTabReloadKey).toHaveBeenCalledWith(
        "group-1",
        "tab-1",
      );
    });
    expect(appMocks.openQuickEditorDraft).not.toHaveBeenCalled();
  });

  it("applies live floating-editor updates to the source tab", async () => {
    const onQuickEditorContentUpdated = vi.fn(
      (
        callback: (content: {
          content: string;
          source: {
            groupId: string;
            tabId: string;
            filePath: string | null;
          } | null;
        }) => void,
      ) => {
        callback({
          content: "# Live floating update",
          source: {
            groupId: "group-1",
            tabId: "tab-1",
            filePath: "/workspace/notes/today.md",
          },
        });
        return () => undefined;
      },
    );
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { ...window.electronAPI, onQuickEditorContentUpdated },
    });

    render(<App />);

    await waitFor(() => {
      expect(appMocks.setTabContent).toHaveBeenCalledWith(
        "group-1",
        "tab-1",
        "# Live floating update",
      );
    });
    expect(
      readEditorViewportPreservation("/workspace/notes/today.md"),
    ).not.toBeNull();
    expect(appMocks.setActiveTab).not.toHaveBeenCalled();
  });

  it("marks a floating update clean only after the matching file and content were saved", () => {
    let acknowledge!: (state: QuickEditorSaveState) => void;
    const unsubscribe = vi.fn();
    window.electronAPI.onQuickEditorSaveState = (listener) => {
      acknowledge = listener;
      return unsubscribe;
    };
    const view = render(<App />);
    const filePath = "/workspace/notes/today.md";
    const saved = { filePath, error: null, savedContent: "" };
    acknowledge(saved);
    appMocks.editorContent = "";
    acknowledge({ ...saved, filePath: "/other/today.md" });
    acknowledge({ ...saved, error: "写入失败" });
    acknowledge({ filePath, error: null });
    expect(appMocks.setFileSaveState).not.toHaveBeenCalled();
    acknowledge(saved);
    expect(appMocks.setFileSaveState).toHaveBeenCalledExactlyOnceWith(
      filePath,
      "clean",
      null,
    );
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("accepts a floating save before the identical debounced write and before reopening", async () => {
    const filePath = "/workspace/notes/today.md";
    const source = { groupId: "group-1", tabId: "tab-1", filePath };
    let acknowledge!: (state: QuickEditorSaveState) => void;
    const writeFile = vi.fn();
    Object.assign(window.electronAPI, {
      writeFile,
      onQuickEditorSaveState: (listener: typeof acknowledge) => {
        acknowledge = listener;
        return () => {};
      },
      onQuickEditorContentUpdated: (
        apply: (value: { content: string; source: typeof source }) => void,
      ) => {
        apply({ content: "主窗和浮窗", source });
        return () => {};
      },
    });
    editorSaveCoordinator.schedule(filePath, "主窗");
    try {
      render(<App />);
      appMocks.editorContent = "主窗和浮窗";
      expect(editorSaveCoordinator.getPendingContent(filePath)).toBe(
        appMocks.editorContent,
      );
      appMocks.setFileSaveState.mockClear();
      acknowledge({
        filePath,
        error: null,
        savedContent: appMocks.editorContent,
      });
      expect(editorSaveCoordinator.hasPending(filePath)).toBe(false);
      expect(appMocks.setFileSaveState).toHaveBeenCalledExactlyOnceWith(
        filePath,
        "clean",
        null,
      );
      expect(editorCache.getContent(filePath)).toBe(appMocks.editorContent);
      await editorSaveCoordinator.flush(filePath);
      expect(writeFile).not.toHaveBeenCalled();
    } finally {
      editorSaveCoordinator.cancel(filePath);
      editorCache.delete(filePath);
    }
  });

  it("preserves pending Markdown and rich edits when a floating write finishes", () => {
    const filePath = "/workspace/notes/today.md";
    let acknowledge!: (state: QuickEditorSaveState) => void;
    window.electronAPI.onQuickEditorSaveState = (listener) => {
      acknowledge = listener;
      return () => {};
    };
    render(<App />);
    const saved = {
      filePath,
      error: null,
      savedContent: appMocks.editorContent,
    };
    editorSaveCoordinator.schedule(filePath, "newer");
    appMocks.setFileSaveState.mockClear();
    try {
      acknowledge(saved);
    } finally {
      editorSaveCoordinator.cancel(filePath);
    }
    const runtime = vi
      .spyOn(richDocumentSessionManager, "getRuntime")
      .mockReturnValue({ hasPendingDocumentChange: () => true } as ReturnType<
        typeof richDocumentSessionManager.getRuntime
      >);
    try {
      acknowledge(saved);
    } finally {
      runtime.mockRestore();
    }
    expect(appMocks.setFileSaveState).not.toHaveBeenCalled();
  });

  it.each(["queued", "writing"])(
    "supersedes a %s main-window save after a newer floating edit",
    async (phase) => {
      const filePath = "/workspace/notes/today.md";
      const source = { groupId: "group-1", tabId: "tab-1", filePath };
      let finishWrite!: () => void;
      const delayedWrite = new Promise<void>((resolve) => {
        finishWrite = resolve;
      });
      let disk = "initial";
      const writeFile = vi.fn(async (_path: string, content: string) => {
        if (content === "A") await delayedWrite;
        disk = content;
      });
      const onQuickEditorContentUpdated = vi.fn(
        (
          apply: (value: { content: string; source: typeof source }) => void,
        ) => {
          disk = "AB";
          apply({ content: disk, source });
          return () => undefined;
        },
      );
      Object.assign(window.electronAPI, {
        writeFile,
        onQuickEditorContentUpdated,
      });

      editorSaveCoordinator.schedule(filePath, "A");
      const firstWrite =
        phase === "writing" ? editorSaveCoordinator.flush(filePath) : null;
      render(<App />);
      finishWrite();
      await firstWrite;
      expect(await editorSaveCoordinator.flush(filePath)).toBe(true);
      expect(disk).toBe("AB");
      expect(editorSaveCoordinator.hasPending(filePath)).toBe(false);
      expect(appMocks.setTabContent).toHaveBeenCalledWith(
        "group-1",
        "tab-1",
        "AB",
      );
    },
  );

  it("does not recreate a source tab closed while its floating editor remains open", async () => {
    appMocks.editorTabExists = false;
    const onQuickEditorContentUpdated = vi.fn(
      (
        callback: (content: {
          content: string;
          source: {
            groupId: string;
            tabId: string;
            filePath: string | null;
          } | null;
        }) => void,
      ) => {
        callback({
          content: "# First floating update",
          source: {
            groupId: "group-1",
            tabId: "tab-1",
            filePath: "/workspace/notes/today.md",
          },
        });
        callback({
          content: "# Second floating update",
          source: {
            groupId: "group-1",
            tabId: "tab-1",
            filePath: "/workspace/notes/today.md",
          },
        });
        return () => undefined;
      },
    );
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { ...window.electronAPI, onQuickEditorContentUpdated },
    });

    render(<App />);

    await waitFor(() => {
      expect(onQuickEditorContentUpdated).toHaveBeenCalledOnce();
    });
    expect(appMocks.openQuickEditorDraft).not.toHaveBeenCalled();
    expect(appMocks.setTabContent).not.toHaveBeenCalled();
    expect(appMocks.setActiveTab).not.toHaveBeenCalled();
  });

  it("does not create draft tabs from unlinked live floating-editor updates", async () => {
    const onQuickEditorContentUpdated = vi.fn(
      (callback: (content: { content: string; source: null }) => void) => {
        callback({ content: "# First unlinked update", source: null });
        callback({ content: "# Second unlinked update", source: null });
        return () => undefined;
      },
    );
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { ...window.electronAPI, onQuickEditorContentUpdated },
    });

    render(<App />);

    await waitFor(() => {
      expect(onQuickEditorContentUpdated).toHaveBeenCalledOnce();
    });
    expect(appMocks.openQuickEditorDraft).not.toHaveBeenCalled();
    expect(appMocks.setTabContent).not.toHaveBeenCalled();
    expect(appMocks.setActiveTab).not.toHaveBeenCalled();
  });

  it.each(["# Saved floating draft", ""])(
    "associates an untitled source tab with content %j after the floating editor saves",
    async (previousContent) => {
      appMocks.editorFilePath = null;
      appMocks.editorContent = previousContent;
      window.electronAPI.onQuickEditorContentUpdated = (callback) => {
        callback({
          content: "# Saved floating draft",
          source: {
            groupId: "group-1",
            tabId: "tab-1",
            filePath: "/workspace/notes/saved.md",
          },
        });
        return () => {};
      };

      render(<App />);

      await waitFor(() => {
        expect(appMocks.setTabFilePath).toHaveBeenCalledWith(
          "group-1",
          "tab-1",
          "/workspace/notes/saved.md",
        );
        expect(appMocks.setTabDirty).toHaveBeenCalledWith(
          "group-1",
          "tab-1",
          false,
        );
      });
      expect(appMocks.openQuickEditorDraft).not.toHaveBeenCalled();
      if (!previousContent) {
        expect(appMocks.setTabContent).toHaveBeenCalledWith(
          "group-1",
          "tab-1",
          "# Saved floating draft",
        );
      }
    },
  );

  it("keeps a newer main-window draft when the floating Save As finishes", () => {
    appMocks.editorFilePath = null;
    appMocks.editorContent = "newer";
    window.electronAPI.onQuickEditorContentUpdated = (callback) => {
      callback({
        content: "older",
        source: {
          groupId: "group-1",
          tabId: "tab-1",
          filePath: "/notes/saved.md",
        },
      });
      return () => {};
    };
    render(<App />);
    expect(appMocks.setTabFilePath).not.toHaveBeenCalled();
    expect(appMocks.setTabContent).not.toHaveBeenCalled();
    expect(appMocks.setTabDirty).not.toHaveBeenCalled();
  });

  it("pushes source-tab edits to the associated floating editor", () => {
    render(<App />);

    const storeListener = appMocks.subscribe.mock.calls[0]?.[0] as
      | ((
          state: EditorStoreSnapshot,
          previousState: EditorStoreSnapshot,
        ) => void)
      | undefined;
    expect(storeListener).toBeTypeOf("function");
    if (!storeListener) return;

    const previousState: EditorStoreSnapshot = {
      panelGroups: [
        {
          id: "group-1",
          tabs: [
            {
              id: "tab-1",
              filePath: "/workspace/notes/today.md",
              content: "# Previous draft",
            },
          ],
        },
      ],
    };
    const state: EditorStoreSnapshot = {
      panelGroups: [
        {
          id: "group-1",
          tabs: [
            {
              id: "tab-1",
              filePath: "/workspace/notes/today.md",
              content: "# Live tab update",
            },
          ],
        },
      ],
    };

    act(() => {
      storeListener(state, previousState);
    });

    expect(window.electronAPI.syncQuickEditorContent).toHaveBeenCalledWith({
      content: "# Live tab update",
      baseContent: "# Previous draft",
      source: {
        groupId: "group-1",
        tabId: "tab-1",
        filePath: "/workspace/notes/today.md",
      },
    });
  });

  it("links a saved draft without requiring a text change and detaches on tab reuse", () => {
    render(<App />);
    const notify = appMocks.subscribe.mock.calls[0][0] as (
      state: EditorStoreSnapshot,
      old: EditorStoreSnapshot,
    ) => void;
    const before = floatingEditorSnapshot("same");
    const saved = {
      panelGroups: [
        {
          id: "group-1",
          tabs: [
            {
              id: "tab-1",
              filePath: "/saved.md",
              content: "same",
              diskContent: "same",
              saveAsRevision: 1,
            },
          ],
        },
      ],
    };
    act(() => notify(saved, before));
    expect(window.electronAPI.syncQuickEditorContent).toHaveBeenCalledWith(
      expect.objectContaining({
        previousSource: { groupId: "group-1", tabId: "tab-1", filePath: null },
        source: expect.objectContaining({ filePath: "/saved.md" }),
        diskContent: "same",
      }),
    );
    const other = {
      panelGroups: [
        {
          id: "group-1",
          tabs: [
            {
              ...saved.panelGroups[0].tabs[0],
              filePath: "/other.md",
              content: "other",
            },
          ],
        },
      ],
    };
    act(() => notify(other, saved));
    expect(window.electronAPI.syncQuickEditorContent).toHaveBeenCalledOnce();
    expect(window.electronAPI.detachQuickEditorSource).toHaveBeenCalledWith({
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/saved.md",
    });
  });

  it("only forwards snapshots while the edited tab has a floating editor", () => {
    let updateLinks!: (ids: string[]) => void;
    const unsubscribe = vi.fn();
    window.electronAPI.onQuickEditorLinkedTabsChanged = (callback) => {
      updateLinks = callback;
      return unsubscribe;
    };
    const view = render(<App />);
    const notify = appMocks.subscribe.mock.calls[0]?.[0] as (
      state: EditorStoreSnapshot,
      previousState: EditorStoreSnapshot,
    ) => void;
    const oldState = floatingEditorSnapshot("old");
    const newState = floatingEditorSnapshot("x".repeat(100_000));
    updateLinks([]);
    notify(newState, oldState);
    updateLinks(["tab-2"]);
    notify(newState, oldState);
    expect(window.electronAPI.syncQuickEditorContent).not.toHaveBeenCalled();
    updateLinks(["tab-1"]);
    notify(newState, oldState);
    updateLinks([]);
    notify(oldState, newState);
    expect(window.electronAPI.syncQuickEditorContent).toHaveBeenCalledOnce();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("detaches a floating-editor source when its tab closes", () => {
    render(<App />);

    const storeListener = appMocks.subscribe.mock.calls[0]?.[0] as
      | ((
          state: EditorStoreSnapshot,
          previousState: EditorStoreSnapshot,
        ) => void)
      | undefined;
    expect(storeListener).toBeTypeOf("function");
    if (!storeListener) return;

    const previousState: EditorStoreSnapshot = {
      panelGroups: [
        {
          id: "group-1",
          tabs: [
            {
              id: "tab-1",
              filePath: "/workspace/notes/today.md",
              content: "# Before closing",
            },
          ],
        },
      ],
    };
    const state: EditorStoreSnapshot = {
      panelGroups: [{ id: "group-1", tabs: [] }],
    };

    act(() => {
      storeListener(state, previousState);
    });

    expect(window.electronAPI.detachQuickEditorSource).toHaveBeenCalledWith({
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/workspace/notes/today.md",
    });
    expect(window.electronAPI.syncQuickEditorContent).not.toHaveBeenCalled();
  });

  it("keeps the code-block cursor at two visual pixels across interface zoom", async () => {
    const getZoomFactor = vi.fn(async () => 0.5);
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { ...window.electronAPI, getZoomFactor },
    });

    render(<App />);

    await waitFor(() => {
      expect(
        document.documentElement.style.getPropertyValue(
          "--editor-code-block-cursor-width",
        ),
      ).toBe("4px");
    });

    getZoomFactor.mockResolvedValueOnce(1);
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2,
    });
    fireEvent(window, new Event("resize"));

    await waitFor(() => {
      expect(
        document.documentElement.style.getPropertyValue(
          "--editor-code-block-cursor-width",
        ),
      ).toBe("2px");
    });
  });

  it("allows the page button to toggle the mounted sidebar panel", () => {
    render(<App />);

    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("expanded");

    fireEvent.click(screen.getByRole("button", { name: "切换侧边栏按钮" }));

    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("collapsed");
    expect(screen.getByTestId("sidebar-panel")).toHaveAttribute(
      "data-collapsed",
      "true",
    );
  });

  it("toggles the same sidebar when pressing Cmd+Shift+B", () => {
    render(<App />);

    fireEvent.keyDown(window, { key: "b", metaKey: true, shiftKey: true });

    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("collapsed");
    expect(screen.getByTestId("sidebar-panel")).toHaveAttribute(
      "data-collapsed",
      "true",
    );
  });

  it("leaves Cmd+B available for editor bold formatting", () => {
    render(<App />);

    fireEvent.keyDown(window, { key: "b", metaKey: true });

    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("expanded");
    expect(screen.getByTestId("sidebar-panel")).toHaveAttribute(
      "data-collapsed",
      "false",
    );
  });

  it("keeps editor and global search behind an open Git dialog inactive", () => {
    const openEditorFind = vi.spyOn(editorFindController, "open");
    try {
      render(
        <>
          <App />
          <div role="dialog" data-git-dialog="main">
            <textarea aria-label="提交信息" />
          </div>
        </>,
      );
      const input = screen.getByLabelText("提交信息");
      input.focus();
      fireEvent.keyDown(input, { key: "f", metaKey: true });
      act(() => {
        window.dispatchEvent(new Event("open-search"));
      });
      expect(openEditorFind).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("dialog", { name: "Global search" }),
      ).toBeNull();
      expect(input).toHaveFocus();
    } finally {
      openEditorFind.mockRestore();
    }
  });

  it("opens file search for the active editor when pressing Cmd+F", () => {
    const openEditorFind = vi.spyOn(editorFindController, "open");
    render(<App />);

    fireEvent.keyDown(window, { key: "f", metaKey: true });

    expect(openEditorFind).toHaveBeenCalledWith("group-1", "tab-1");
    openEditorFind.mockRestore();
  });

  it("opens global search when receiving the title bar search event", () => {
    render(<App />);

    act(() => {
      window.dispatchEvent(new Event("open-search"));
    });

    expect(
      screen.getByRole("dialog", { name: "Global search" }),
    ).toBeInTheDocument();
  });

  it("toggles the same sidebar when receiving the menu action", () => {
    render(<App />);

    act(() => {
      menuActionHandler?.("toggleSidebar");
    });

    expect(screen.getByTestId("sidebar-state")).toHaveTextContent("collapsed");
    expect(screen.getByTestId("sidebar-panel")).toHaveAttribute(
      "data-collapsed",
      "true",
    );
  });

  it("does not apply editor typography settings to the document", () => {
    document.documentElement.style.fontSize = "";
    document.body.style.fontFamily = "";

    render(<App />);

    expect(document.documentElement.style.fontSize).toBe("");
    expect(document.body.style.fontFamily).toBe("");
  });

  it("does not render in-app reminder notifications by default", () => {
    useReminderStore.setState({ triggeredReminder });

    render(<App />);

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
