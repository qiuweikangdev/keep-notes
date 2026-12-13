import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeResult, type WorkspaceChangeBatch } from "@shared/types";
import {
  backgroundEditorSaveCoordinator,
  editorCache,
  editorSaveCoordinator,
  registerEditorChangeFlusher,
  richDocumentSessionManager,
} from "@/features/editor/lib/editor-runtime";
import type { RichDocumentRuntime } from "@/features/editor/lib/rich-document-session-manager";
import { useEditorStore, type EditorMode } from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";
import { GIT_STATUS_CHANGE_EVENT } from "@/features/git/lib/git-status-change";
import { APP_TOAST_EVENT } from "@/lib/app-toast";
import { useElectron } from "./use-electron";
import { useImagePreviewStore } from "@/features/image-preview/store/image-preview.store";

describe("useElectron workspace tree loading", () => {
  const readDirectory = vi.fn();
  const generateTree = vi.fn();
  const generateFullTree = vi.fn();
  const watchWorkspace = vi.fn().mockResolvedValue(undefined);
  const unwatchWorkspace = vi.fn().mockResolvedValue(undefined);
  let workspaceChanged: ((batch: WorkspaceChangeBatch) => void) | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    backgroundEditorSaveCoordinator.cancelAll();
    workspaceChanged = undefined;
    useTreeStore.getState().resetTree();
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        readDirectory,
        generateTree,
        generateFullTree,
        watchWorkspace,
        unwatchWorkspace,
        onWorkspaceChanged: vi.fn(
          (callback: (batch: WorkspaceChangeBatch) => void) => {
            workspaceChanged = callback;
            return vi.fn();
          },
        ),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never switches workspaces when a Git refresh resolves late", async () => {
    const pending = createDeferred<unknown>();
    const root = { title: "notes", key: "/notes" };
    const other = { title: "other", key: "/other" };
    useTreeStore.getState().setWorkspaceTree([], root);
    readDirectory.mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useElectron());
    const refresh = result.current.refreshCurrentWorkspace(root.key);
    expect(readDirectory).toHaveBeenCalledWith(root.key);
    useTreeStore.getState().setWorkspaceTree([], other);
    pending.resolve({
      code: CodeResult.Success,
      data: { children: [{ title: "a.md", key: "/notes/a.md" }] },
    });
    await refresh;
    await result.current.refreshCurrentWorkspace(root.key);
    expect(readDirectory).toHaveBeenCalledOnce();
    expect(generateTree).not.toHaveBeenCalled();
    expect(watchWorkspace).not.toHaveBeenCalled();
    expect(useTreeStore.getState()).toMatchObject({
      treeRoot: other,
      treeData: [],
    });
  });

  it("deduplicates concurrent reads and caches loaded directory children", async () => {
    useTreeStore.setState({
      treeRoot: { title: "notes", key: "/notes" },
      treeData: [
        {
          title: "docs",
          key: "/notes/docs",
          children: [],
          isLoaded: false,
        },
      ],
    });
    readDirectory.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        children: [{ title: "daily.md", key: "/notes/docs/daily.md" }],
      },
    });
    const { result } = renderHook(() => useElectron());

    await act(async () => {
      await Promise.all([
        result.current.loadDirectory("/notes/docs"),
        result.current.loadDirectory("/notes/docs"),
      ]);
      await result.current.loadDirectory("/notes/docs");
    });

    expect(readDirectory).toHaveBeenCalledTimes(1);
    expect(useTreeStore.getState().treeData[0]).toMatchObject({
      isLoaded: true,
      children: [{ key: "/notes/docs/daily.md" }],
    });
  });

  it("delays the local loading indicator to avoid flicker on fast reads", async () => {
    vi.useFakeTimers();
    useTreeStore.setState({
      treeRoot: { title: "notes", key: "/notes" },
      treeData: [
        {
          title: "docs",
          key: "/notes/docs",
          children: [],
          isLoaded: false,
        },
      ],
    });
    let resolveRead:
      | ((value: { code: CodeResult; data: { children: never[] } }) => void)
      | undefined;
    readDirectory.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
    );
    const { result } = renderHook(() => useElectron());

    const loadPromise = result.current.loadDirectory("/notes/docs");
    act(() => vi.advanceTimersByTime(119));
    expect(
      useTreeStore.getState().loadingDirectoryKeys.has("/notes/docs"),
    ).toBe(false);

    act(() => vi.advanceTimersByTime(1));
    expect(
      useTreeStore.getState().loadingDirectoryKeys.has("/notes/docs"),
    ).toBe(true);

    resolveRead?.({
      code: CodeResult.Success,
      data: { children: [] },
    });
    await act(async () => loadPromise);
    expect(
      useTreeStore.getState().loadingDirectoryKeys.has("/notes/docs"),
    ).toBe(false);
  });

  it("builds the complete tree only when search requests it", async () => {
    useTreeStore.setState({
      treeRoot: { title: "notes", key: "/notes" },
      treeData: [
        {
          title: "docs",
          key: "/notes/docs",
          children: [],
          isLoaded: false,
        },
      ],
      isTreeFullyLoaded: false,
    });
    generateFullTree.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        treeRoot: { title: "notes", key: "/notes" },
        treeData: [{ title: "daily.md", key: "/notes/deep/daily.md" }],
      },
    });
    const { result } = renderHook(() => useElectron());

    await act(async () => {
      await result.current.ensureFullTreeLoaded();
      await result.current.ensureFullTreeLoaded();
    });

    expect(generateFullTree).toHaveBeenCalledTimes(1);
    expect(useTreeStore.getState().isTreeFullyLoaded).toBe(true);
    expect(useTreeStore.getState().fullTreeData).toEqual([
      { title: "daily.md", key: "/notes/deep/daily.md" },
    ]);
    expect(useTreeStore.getState().treeData).toEqual([
      {
        title: "docs",
        key: "/notes/docs",
        children: [],
        isLoaded: false,
      },
    ]);
  });

  it("refreshes only the loaded parent of a structural workspace change", async () => {
    generateTree.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        treeRoot: { title: "notes", key: "/workspace/notes" },
        treeData: [
          {
            title: "docs",
            key: "/workspace/notes/docs",
            children: [],
            isLoaded: false,
          },
        ],
      },
    });
    readDirectory.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        children: [
          {
            title: "new.md",
            key: "/workspace/notes/docs/new.md",
          },
        ],
      },
    });
    const { result } = renderHook(() => useElectron());
    await act(async () => {
      await result.current.loadTree("/workspace/notes");
      await result.current.loadDirectory("/workspace/notes/docs");
    });
    readDirectory.mockClear();
    const notify = vi.fn();
    window.addEventListener(GIT_STATUS_CHANGE_EVENT, notify);
    try {
      for (const [rootPath, path] of [
        ["/workspace/other", "/workspace/other/old.md"],
        ["/workspace/notes", "/workspace/notes/.git/index"],
        ["/workspace/notes", "/workspace/notes/touched.md"],
      ]) {
        workspaceChanged?.({
          rootPath,
          events: [{ path, eventType: "change" }],
          hasUnknownPath: false,
        });
      }
      expect(notify).toHaveBeenCalledOnce();
      expect(readDirectory).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(GIT_STATUS_CHANGE_EVENT, notify);
    }

    act(() => {
      workspaceChanged?.({
        rootPath: "/workspace/notes",
        events: [
          {
            eventType: "rename",
            path: "/workspace/notes/docs/new.md",
          },
          {
            eventType: "change",
            path: "/workspace/notes/unchanged.md",
          },
        ],
        hasUnknownPath: false,
      });
    });

    await waitFor(() => {
      expect(readDirectory).toHaveBeenCalledTimes(1);
      expect(readDirectory).toHaveBeenCalledWith("/workspace/notes/docs");
    });
  });

  it("clears old editor tabs when loading a different workspace", async () => {
    useTreeStore.setState({
      treeRoot: { title: "old", key: "/workspace/old" },
      treeData: [],
      selectedKey: "/workspace/old/note.md",
      expandedKeys: new Set(["/workspace/old", "/workspace/old/docs"]),
      loadingDirectoryKeys: new Set(["/workspace/old/docs"]),
    });
    useEditorStore.setState({
      activeGroupId: "group-old",
      panelGroups: [
        {
          id: "group-old",
          activeTabId: "tab-old",
          direction: "horizontal",
          tabs: [
            {
              id: "tab-old",
              filePath: "/workspace/old/note.md",
              pendingFilePath: null,
              content: "# Old workspace",
              wordCount: 16,
              isDirty: false,
              reloadKey: 0,
              mode: "source",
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
    generateTree.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        treeRoot: { title: "new", key: "/workspace/new" },
        treeData: [{ title: "fresh.md", key: "/workspace/new/fresh.md" }],
      },
    });
    const { result } = renderHook(() => useElectron());

    await act(async () => {
      await result.current.loadTree("/workspace/new");
    });

    expect(useTreeStore.getState().treeRoot).toEqual({
      title: "new",
      key: "/workspace/new",
    });
    expect(useTreeStore.getState().selectedKey).toBeNull();
    expect(useTreeStore.getState().expandedKeys).toEqual(
      new Set(["/workspace/new"]),
    );
    expect(useTreeStore.getState().loadingDirectoryKeys).toEqual(new Set());
    expect(useEditorStore.getState().panelGroups).toHaveLength(1);
    expect(useEditorStore.getState().panelGroups[0].tabs).toEqual([]);
  });
});

describe("useElectron file reuse", () => {
  const readFile = vi.fn();
  const writeFile = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    useTreeStore.getState().resetTree();
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        readFile,
        writeFile,
      },
    });
  });

  it("ignores expired reads even when the latest request goes back to the same file", async () => {
    setupOpenFileTab("original.md", "original", "source");
    const first = createDeferred<string>();
    const middle = createDeferred<string>();
    const latest = createDeferred<string>();
    readFile
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(middle.promise)
      .mockReturnValueOnce(latest.promise);
    const { result } = renderHook(() => useElectron());
    const open = async (path: string, count: number) => {
      const loading = result.current.openFile(path);
      await waitFor(() => expect(readFile).toHaveBeenCalledTimes(count));
      return { loading };
    };
    const a = await open("repeat-a.md", 1);
    const b = await open("repeat-b.md", 2);
    const newest = await open("repeat-a.md", 3);
    first.resolve("expired");
    middle.resolve("expired B");
    await act(async () => {
      await Promise.all([a.loading, b.loading]);
    });
    const pending = useEditorStore.getState().panelGroups[0].tabs[0];
    const selected = useTreeStore.getState().selectedKey;
    latest.resolve("latest A");
    await act(() => newest.loading);
    expect(pending).toMatchObject({
      pendingFilePath: "repeat-a.md",
      loadStatus: "loading",
      errorMessage: null,
    });
    expect(selected).toBe("repeat-a.md");
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      filePath: "repeat-a.md",
      content: "latest A",
      loadStatus: "ready",
    });
  });

  it("explains a failed file switch while keeping the original content selected", async () => {
    setupOpenFileTab("before.md", "draft", "source");
    readFile.mockRejectedValueOnce(new Error("read failed"));
    const notify = vi.fn();
    window.addEventListener(APP_TOAST_EVENT, notify);
    try {
      const { result } = renderHook(() => useElectron());
      await act(() => result.current.openFile("/folder/missing.md"));
      expect(useTreeStore.getState().selectedKey).toBe("before.md");
      expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
        filePath: "before.md",
        content: "draft",
        loadStatus: "ready",
      });
      expect(notify.mock.calls[0]?.[0].detail).toEqual({
        variant: "error",
        message: "无法打开「missing.md」，已保留当前文档。",
      });
    } finally {
      window.removeEventListener(APP_TOAST_EVENT, notify);
    }
  });

  it("does not move the file tree selection when a background tab fails to load", async () => {
    setupOpenFileTab("original.md", "draft", "source");
    let fail!: (error: Error) => void;
    readFile.mockReturnValueOnce(
      new Promise<string>((_, reject) => {
        fail = reject;
      }),
    );
    const { result } = renderHook(() => useElectron());
    const pending = result.current.openFile("background.md");
    await waitFor(() => expect(readFile).toHaveBeenCalled());
    act(() => {
      useEditorStore.getState().addTab("group-open-file");
      useTreeStore.getState().setSelectedKey("selected.md");
    });
    fail(new Error("background read failed"));
    await act(() => pending);
    expect(useTreeStore.getState().selectedKey).toBe("selected.md");
    expect(useEditorStore.getState().panelGroups[0].tabs[0].loadStatus).toBe(
      "ready",
    );
  });

  it("opens an externally requested file in a new tab", async () => {
    const previousPath = "C:/notes/current.md";
    const targetPath = "C:/outside/external.md";
    setupOpenFileTab(previousPath, "# Current", "source");
    readFile.mockResolvedValue("# External");
    const { result } = renderHook(() => useElectron());

    await act(async () => {
      await result.current.openFile(targetPath, undefined, {
        openInNewTab: true,
      });
    });

    const tabs = useEditorStore.getState().panelGroups[0].tabs;
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toMatchObject({
      filePath: previousPath,
      content: "# Current",
    });
    expect(tabs[1]).toMatchObject({
      filePath: targetPath,
      content: "# External",
      loadStatus: "ready",
    });
  });

  it("previews an image without replacing a dirty draft or reading it as Markdown", async () => {
    setupOpenFileTab(null, "# Unsaved draft", "source");
    const before = useEditorStore.getState().panelGroups;
    const { result } = renderHook(() => useElectron());
    const filePath = "C:/notes/attachments/icon.ico";
    try {
      await act(() => result.current.openFile(filePath));
      expect(useImagePreviewStore.getState().filePath).toBe(filePath);
      expect(useEditorStore.getState().panelGroups).toBe(before);
      expect(useTreeStore.getState().selectedKey).toBe(filePath);
      expect(readFile).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
    } finally {
      useImagePreviewStore.getState().close();
    }
  });

  it.each([
    { label: "small", contentLength: 9_999 },
    { label: "large", contentLength: 10_000 },
  ])(
    "opens the target before a previous $label rich-text serialization settles",
    async ({ contentLength }) => {
      vi.useFakeTimers();
      const previousPath = `C:/notes/rich-${contentLength}-previous.md`;
      const targetPath = `C:/notes/rich-${contentLength}-target.md`;
      const deferredSerialization = createDeferred<void>();
      const serializePendingChange = vi.fn(async () => {
        await deferredSerialization.promise;
        editorSaveCoordinator.schedule(previousPath, "# Latest");
      });
      const runtime: RichDocumentRuntime = {
        path: previousPath,
        surface: document.createElement("div"),
        serializePendingChange,
        cancelPendingWork: vi.fn(),
        destroy: vi.fn(),
        isDirty: () => true,
        isSaving: () => false,
        isReloading: () => false,
      };
      const unregisterRuntime = richDocumentSessionManager.registerRuntime(
        previousPath,
        runtime,
      );
      const unregisterFlusher = registerEditorChangeFlusher(
        "group-open-file",
        "tab-open-file",
        () => richDocumentSessionManager.serializePendingChange(previousPath),
      );
      setupOpenFileTab(previousPath, "x".repeat(contentLength), "rich");
      readFile.mockResolvedValue("# Target");
      const { result } = renderHook(() => useElectron());
      let openPromise: Promise<void> | undefined;

      try {
        openPromise = result.current.openFile(targetPath);

        expect(readFile).toHaveBeenCalledWith(targetPath);
        await act(async () => openPromise);
        expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
          filePath: targetPath,
          content: "# Target",
          loadStatus: "ready",
        });
        expect(
          richDocumentSessionManager.getBoundTabIds(previousPath),
        ).toContain("tab-open-file");
        expect(backgroundEditorSaveCoordinator.hasPending(previousPath)).toBe(
          true,
        );

        await act(async () => vi.runOnlyPendingTimersAsync());
        expect(serializePendingChange).toHaveBeenCalledOnce();
        expect(
          richDocumentSessionManager.getBoundTabIds(previousPath),
        ).toContain("tab-open-file");

        await act(async () => {
          deferredSerialization.resolve();
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(writeFile).toHaveBeenCalledWith(previousPath, "# Latest");
        expect(
          richDocumentSessionManager.getBoundTabIds(previousPath),
        ).not.toContain("tab-open-file");
        expect(backgroundEditorSaveCoordinator.hasPending(previousPath)).toBe(
          false,
        );
      } finally {
        deferredSerialization.resolve();
        await act(async () => {
          await vi.runOnlyPendingTimersAsync();
          await openPromise;
        });
        unregisterFlusher();
        unregisterRuntime();
        editorSaveCoordinator.cancel(previousPath);
        vi.useRealTimers();
      }
    },
  );

  it("retains and retries a large rich-text background save after serialization fails", async () => {
    vi.useFakeTimers();
    const previousPath = "C:/notes/large-retry-previous.md";
    const targetPath = "C:/notes/large-retry-target.md";
    const serializePendingChange = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("serialize failed"))
      .mockImplementationOnce(async () => {
        editorSaveCoordinator.schedule(previousPath, "# Retried latest");
      });
    const runtime: RichDocumentRuntime = {
      path: previousPath,
      surface: document.createElement("div"),
      serializePendingChange,
      cancelPendingWork: vi.fn(),
      destroy: vi.fn(),
      isDirty: () => true,
      isSaving: () => false,
      isReloading: () => false,
    };
    const unregisterRuntime = richDocumentSessionManager.registerRuntime(
      previousPath,
      runtime,
    );
    setupOpenFileTab(previousPath, "x".repeat(10_000), "rich");
    readFile.mockResolvedValue("# Target");
    const { result } = renderHook(() => useElectron());

    try {
      await act(async () => result.current.openFile(targetPath));
      await act(async () => vi.runOnlyPendingTimersAsync());

      expect(backgroundEditorSaveCoordinator.hasPending(previousPath)).toBe(
        true,
      );
      expect(richDocumentSessionManager.getBoundTabIds(previousPath)).toContain(
        "tab-open-file",
      );

      await expect(
        backgroundEditorSaveCoordinator.getNextCloseSnapshot(),
      ).resolves.toBeNull();
      expect(serializePendingChange).toHaveBeenCalledTimes(2);
      expect(writeFile).toHaveBeenCalledWith(previousPath, "# Retried latest");
      expect(backgroundEditorSaveCoordinator.hasPending(previousPath)).toBe(
        false,
      );
      expect(
        richDocumentSessionManager.getBoundTabIds(previousPath),
      ).not.toContain("tab-open-file");
    } finally {
      backgroundEditorSaveCoordinator.cancelAll();
      unregisterRuntime();
      editorSaveCoordinator.cancel(previousPath);
      vi.useRealTimers();
    }
  });

  it("keeps source-mode reuse synchronous", async () => {
    const content = "x".repeat(10_000);
    const mode = "source";
    const previousPath = `C:/notes/${mode}-${content.length}-previous.md`;
    const targetPath = `C:/notes/${mode}-${content.length}-target.md`;
    const deferredFlush = createDeferred<void>();
    const unregisterFlusher = registerEditorChangeFlusher(
      "group-open-file",
      "tab-open-file",
      () => deferredFlush.promise,
    );
    setupOpenFileTab(previousPath, content, mode);
    readFile.mockResolvedValue("# Target");
    const { result } = renderHook(() => useElectron());
    const openPromise = result.current.openFile(targetPath);

    try {
      expect(readFile).not.toHaveBeenCalled();
      deferredFlush.resolve();
      await act(async () => openPromise);
      expect(readFile).toHaveBeenCalledWith(targetPath);
    } finally {
      deferredFlush.resolve();
      await act(async () => openPromise);
      unregisterFlusher();
      editorSaveCoordinator.cancel(previousPath);
    }
  });

  it("keeps local edits and a recoverable copy of divergent disk content after a cache hit", async () => {
    const path = "cache-test.md";
    setupOpenFileTab("first.md", "first", "source");
    const read = createDeferred<string>();
    editorCache.setContent(path, "cached");
    readFile.mockReturnValueOnce(read.promise);
    const { result } = renderHook(() => useElectron());
    let loading: Promise<void>;
    await act(async () => {
      loading = result.current.openFile(path);
    });
    const group = useEditorStore.getState().panelGroups[0];
    expect(group.tabs[0].content).toBe("cached");
    act(() => {
      useEditorStore
        .getState()
        .setTabContent(group.id, group.activeTabId, "cached+edited");
      editorSaveCoordinator.schedule(path, "cached+edited");
    });
    await act(async () => {
      read.resolve("external");
      await loading;
    });
    const current = useEditorStore.getState().panelGroups[0];
    expect(current.activeTabId).toBe(group.activeTabId);
    expect(current.tabs[0]).toMatchObject({
      content: "cached+edited",
      isDirty: true,
    });
    expect(current.tabs[1]).toMatchObject({
      content: "external",
      mode: "source",
      filePath: null,
      isDirty: true,
    });
    expect(editorSaveCoordinator.getPendingContent(path)).toBe("cached+edited");
    editorSaveCoordinator.cancel(path);
    editorCache.delete(path);
  });

  it("keeps a failed source write attached to the old tab until retry succeeds", async () => {
    const path = "a.md";
    setupOpenFileTab(path, "unsaved", "source");
    editorSaveCoordinator.schedule(path, "unsaved");
    writeFile.mockRejectedValueOnce(new Error("write failed"));
    readFile.mockResolvedValue("next");
    const { result } = renderHook(() => useElectron());
    await act(async () => result.current.openFile("b.md"));
    expect(readFile).not.toHaveBeenCalled();
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      filePath: path,
      isDirty: true,
      content: "unsaved",
      saveStatus: "error",
    });
    expect(useTreeStore.getState().selectedKey).toBe(path);
    expect(editorSaveCoordinator.getPendingContent(path)).toBe("unsaved");
    await act(async () => result.current.openFile("b.md"));
    expect(writeFile).toHaveBeenLastCalledWith(path, "unsaved");
    expect(readFile).toHaveBeenCalledWith("b.md");
    expect(editorSaveCoordinator.hasPending(path)).toBe(false);
  });
});

function setupOpenFileTab(
  path: string | null,
  content: string,
  mode: EditorMode,
): void {
  useEditorStore.setState({
    activeGroupId: "group-open-file",
    content,
    filePath: path,
    isDirty: true,
    panelGroups: [
      {
        id: "group-open-file",
        activeTabId: "tab-open-file",
        direction: "horizontal",
        tabs: [
          {
            id: "tab-open-file",
            filePath: path,
            pendingFilePath: null,
            content,
            wordCount: content.length,
            isDirty: true,
            reloadKey: 0,
            mode,
            loadStatus: "ready",
            saveStatus: "dirty",
            errorMessage: null,
            parseErrorMessage: null,
            scrollTop: 0,
          },
        ],
      },
    ],
  });
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}
