import { render, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  editorSaveCoordinator,
  registerEditorChangeFlusher,
  richDocumentSessionManager,
} from "@/features/editor/lib/editor-runtime";
import { CodeResult } from "@/types";
import {
  useEditorStore,
  type EditorPanelGroup,
  type EditorTab,
} from "@/store/editor.store";
import { APP_TOAST_EVENT } from "@/lib/app-toast";
import { useKeyboardShortcuts } from "./use-keyboard-shortcuts";

function KeyboardShortcutsHarness() {
  useKeyboardShortcuts();
  return null;
}

function currentTab() {
  return useEditorStore.getState().panelGroups[0].tabs[0];
}

function setActiveEditorTab(
  filePath: string | null,
  content: string,
  temporaryTitle?: string | null,
) {
  const state = useEditorStore.getState();
  const group = state.panelGroups[0];
  const tab = group.tabs[0];
  const nextTab: EditorTab = {
    ...tab,
    filePath,
    diskContent: filePath ? content : undefined,
    temporaryTitle,
    content,
    isDirty: true,
    saveStatus: "dirty",
  };
  const nextGroup: EditorPanelGroup = {
    ...group,
    tabs: [nextTab],
    activeTabId: nextTab.id,
  };

  useEditorStore.setState({
    panelGroups: [nextGroup],
    activeGroupId: nextGroup.id,
    filePath,
    content,
    isDirty: true,
  });
}

describe("useKeyboardShortcuts save action", () => {
  const saveAs = vi.fn();
  const writeFile = vi.fn();
  let menuActionListener: ((action: "closeTab" | "saveAs") => void) | null =
    null;

  beforeEach(() => {
    vi.useRealTimers();
    const state = useEditorStore.getState();
    const group = state.panelGroups[0];
    if (group.tabs.length === 0) state.addTab(group.id);
    saveAs.mockResolvedValue({
      code: CodeResult.Success,
      data: { filePath: "/notes/new.md" },
    });
    writeFile.mockResolvedValue(undefined);
    menuActionListener = null;

    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        getPlatform: () => "darwin",
        onMenuAction: (listener: (action: "closeTab" | "saveAs") => void) => {
          menuActionListener = listener;
          return () => undefined;
        },
        saveAs,
        writeFile,
      },
    });
  });

  afterEach(() => {
    editorSaveCoordinator.cancel("/notes/close-shortcut.md");
    cleanup();
    vi.clearAllMocks();
  });

  it("ignores editor shortcuts and menu actions until the Git dialog closes", async () => {
    setActiveEditorTab("/notes/close-shortcut.md", "# Latest");
    const { rerender } = render(
      <>
        <KeyboardShortcutsHarness />
        <div data-git-dialog="main" role="dialog">
          <textarea aria-label="提交信息" />
        </div>
      </>,
    );
    fireEvent.keyDown(document.querySelector("textarea")!, {
      key: "w",
      ctrlKey: true,
    });
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    menuActionListener?.("saveAs");
    menuActionListener?.("closeTab");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saveAs).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(useEditorStore.getState().panelGroups[0].tabs).toHaveLength(1);
    rerender(<KeyboardShortcutsHarness />);
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(writeFile).toHaveBeenCalledOnce());
  });

  it("saves an existing active editor file without opening the save dialog", async () => {
    setActiveEditorTab("/notes/existing.md", "# Existing");
    render(<KeyboardShortcutsHarness />);

    fireEvent.keyDown(window, { key: "s", metaKey: true });

    await waitFor(() => {
      expect(writeFile).toHaveBeenCalledWith(
        "/notes/existing.md",
        "# Existing",
        "# Existing",
      );
    });
    expect(saveAs).not.toHaveBeenCalled();
  });

  it("flushes the shared rich document when saving from an untouched source pane", async () => {
    const path = "/notes/split.md";
    setActiveEditorTab(path, "# Before");
    const { id, activeTabId } = useEditorStore.getState().panelGroups[0];
    useEditorStore.getState().setTabMode(id, activeTabId, "source");
    let pending = true;
    const unregister = richDocumentSessionManager.registerRuntime(path, {
      path,
      surface: document.createElement("div"),
      hasPendingDocumentChange: () => pending,
      serializePendingChange: async () => {
        useEditorStore.getState().syncFileContent(path, "# Rich edit");
        pending = false;
      },
      destroy: vi.fn(),
      cancelPendingWork: vi.fn(),
      isDirty: () => true,
      isSaving: () => false,
      isReloading: () => false,
    });
    try {
      render(<KeyboardShortcutsHarness />);
      fireEvent.keyDown(window, { key: "s", metaKey: true });
      await waitFor(() =>
        expect(writeFile).toHaveBeenCalledWith(path, "# Rich edit", "# Before"),
      );
    } finally {
      unregister();
    }
  });

  it("keeps Cmd+S on the original file when a split merge opens a conflict draft", async () => {
    setActiveEditorTab("/notes/original.md", "# Before");
    const state = useEditorStore.getState();
    const { id, activeTabId } = state.panelGroups[0];
    const unregister = registerEditorChangeFlusher(
      id,
      activeTabId,
      async () => {
        state.setTabContent(id, activeTabId, "# Updated");
        state.setTabContent(id, state.addTab(id), "# Conflict draft");
      },
    );
    try {
      render(<KeyboardShortcutsHarness />);
      fireEvent.keyDown(window, { key: "s", metaKey: true });
      await waitFor(() => expect(writeFile).toHaveBeenCalledOnce());
      expect(writeFile).toHaveBeenCalledWith(
        "/notes/original.md",
        "# Updated",
        "# Before",
      );
      expect(useEditorStore.getState().panelGroups[0].tabs[1].isDirty).toBe(
        true,
      );
    } finally {
      unregister();
    }
  });

  it("abandons a pending save when that tab starts displaying a different file", async () => {
    setActiveEditorTab("/notes/original.md", "# Before");
    const state = useEditorStore.getState();
    const { id, activeTabId } = state.panelGroups[0];
    const unregister = registerEditorChangeFlusher(
      id,
      activeTabId,
      async () => {
        state.beginTabLoad(id, activeTabId, "/notes/other.md");
        state.completeTabLoad(id, activeTabId, "/notes/other.md", "# Other");
      },
    );
    try {
      render(<KeyboardShortcutsHarness />);
      fireEvent.keyDown(window, { key: "s", metaKey: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(writeFile).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it("binds Save As to the original draft if another tab opens during the dialog", async () => {
    setActiveEditorTab(null, "# Original");
    saveAs.mockImplementationOnce(async () => {
      const state = useEditorStore.getState();
      const group = state.panelGroups[0].id;
      state.setTabContent(group, state.addTab(group), "# Other");
      return { code: CodeResult.Success, data: { filePath: "/notes/new.md" } };
    });
    render(<KeyboardShortcutsHarness />);
    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
    expect(useEditorStore.getState().panelGroups[0].tabs).toMatchObject([
      { filePath: "/notes/new.md", content: "# Original", isDirty: false },
      { filePath: null, content: "# Other", isDirty: true },
    ]);
  });

  it("keeps newer changes dirty when the Save As dialog has already received an older snapshot", async () => {
    setActiveEditorTab("/notes/original.md", "# Original");
    saveAs.mockImplementationOnce(async () => {
      const state = useEditorStore.getState();
      const { id, activeTabId } = state.panelGroups[0];
      state.setTabContent(id, activeTabId, "# Newer");
      return { code: CodeResult.Success, data: { filePath: "/notes/new.md" } };
    });
    render(<KeyboardShortcutsHarness />);
    menuActionListener?.("saveAs");
    await waitFor(() => expect(saveAs).toHaveBeenCalledWith("# Original"));
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      filePath: "/notes/original.md",
      content: "# Newer",
      isDirty: true,
    });
  });

  it("associates an untitled tab with the saved file and saves edits directly afterward", async () => {
    setActiveEditorTab(null, "# Untitled");
    render(<KeyboardShortcutsHarness />);

    fireEvent.keyDown(window, { key: "s", metaKey: true });

    await waitFor(() => {
      expect(saveAs).toHaveBeenCalledWith("# Untitled");
      expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
        filePath: "/notes/new.md",
        isDirty: false,
      });
    });

    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => {
      expect(writeFile).toHaveBeenCalledWith(
        "/notes/new.md",
        "# Untitled",
        "# Untitled",
      );
    });
    expect(saveAs).toHaveBeenCalledTimes(1);
  });

  it("shows a failed Save As, skips a cancellation and clears the old error on success", async () => {
    setActiveEditorTab("/notes/failed.md", "untouched");
    const state = useEditorStore.getState();
    state.setFileSaveState("/notes/failed.md", "error", "disk full");
    const toast = vi.fn();
    window.addEventListener(APP_TOAST_EVENT, toast);
    try {
      saveAs.mockResolvedValueOnce({ code: CodeResult.Fail });
      saveAs.mockResolvedValueOnce({
        code: CodeResult.Fail,
        message: "文件保存失败",
      });
      render(<KeyboardShortcutsHarness />);
      menuActionListener?.("saveAs");
      await waitFor(() => expect(saveAs).toHaveBeenCalledOnce());
      expect(toast).not.toHaveBeenCalled();
      menuActionListener?.("saveAs");
      await waitFor(() => expect(toast).toHaveBeenCalledOnce());
      expect(toast.mock.calls[0][0].detail.message).toBe("文件保存失败");
      expect(currentTab()).toMatchObject({
        filePath: "/notes/failed.md",
        isDirty: true,
        saveStatus: "error",
      });
      menuActionListener?.("saveAs");
      await waitFor(() =>
        expect(currentTab()).toMatchObject({
          filePath: "/notes/new.md",
          content: "untouched",
          saveStatus: "clean",
          isDirty: false,
          errorMessage: null,
        }),
      );
    } finally {
      window.removeEventListener(APP_TOAST_EVENT, toast);
    }
  });

  it("uses an untitled tab's temporary title as the save dialog file name", async () => {
    setActiveEditorTab(null, "# Draft", "会议记录");
    render(<KeyboardShortcutsHarness />);

    fireEvent.keyDown(window, { key: "s", metaKey: true });

    await waitFor(() => {
      expect(saveAs).toHaveBeenCalledWith("# Draft", "会议记录");
    });
  });

  it("saves the active tab before Cmd+W removes it", async () => {
    setActiveEditorTab("/notes/close-shortcut.md", "# Latest");
    render(<KeyboardShortcutsHarness />);

    fireEvent.keyDown(window, { key: "w", metaKey: true });

    await waitFor(() => {
      expect(writeFile).toHaveBeenCalledWith(
        "/notes/close-shortcut.md",
        "# Latest",
        "# Latest",
      );
      expect(useEditorStore.getState().panelGroups[0].tabs).toHaveLength(0);
    });
  });

  it("routes the application menu close action through the same save path", async () => {
    setActiveEditorTab("/notes/close-shortcut.md", "# Menu latest");
    render(<KeyboardShortcutsHarness />);

    menuActionListener?.("closeTab");

    await waitFor(() => {
      expect(writeFile).toHaveBeenCalledWith(
        "/notes/close-shortcut.md",
        "# Menu latest",
        "# Menu latest",
      );
      expect(useEditorStore.getState().panelGroups[0].tabs).toHaveLength(0);
    });
  });
});
