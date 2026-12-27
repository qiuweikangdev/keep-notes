import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import { is } from "@electron-toolkit/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { moveFilePath } from "./file-path-move";
import { guardUpdateWindows } from "./update-window-guard";
import { IPC_CHANNELS } from "../shared/constants";
import {
  configureQuickEditorGlobalShortcuts,
  consumePendingQuickEditorContent,
  createQuickEditorWindow,
  detachQuickEditorSource,
  disposeQuickEditorWindow,
  getQuickEditorCollapsed,
  getQuickEditorWindowsForUpdate,
  prepareQuickEditorsForUpdate,
  flushQuickEditorContent,
  returnToMainWindowFromQuickEditor,
  saveQuickEditorContent,
  saveEditorDocument,
  setQuickEditorCollapsed,
  showQuickEditorWindow,
  syncQuickEditorContent,
} from "./quick-editor-window";

const windowMocks = vi.hoisted(() => ({
  checkAndCloseWindow: vi.fn(),
  focusMainWindow: vi.fn(),
  getMainWindow: vi.fn(),
  mainWindow: {
    isDestroyed: vi.fn(() => false),
    isVisible: vi.fn(() => true),
    on: vi.fn(),
    removeListener: vi.fn(),
    webContents: {
      send: vi.fn(),
    },
  },
}));

const fileMocks = vi.hoisted(() => ({
  readFileContent: vi.fn(),
  saveAsDialog: vi.fn(),
  writeFileContent: vi.fn<typeof import("./document-write").writeDocument>(
    async () => undefined,
  ),
}));

const electronMocks = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void;
  let nextWebContentsId = 1;

  class MockBrowserWindow {
    private destroyed = false;
    private bounds: Electron.Rectangle;
    readonly handlers = new Map<string, Handler>();
    readonly options: Electron.BrowserWindowConstructorOptions;
    readonly webContentsHandlers = new Map<string, Handler[]>();
    readonly webContents = {
      id: nextWebContentsId++,
      executeJavaScript: vi.fn(async () => "latest snapshot"),
      once: vi.fn((event: string, handler: Handler) => {
        const handlers = this.webContentsHandlers.get(event) ?? [];
        handlers.push(handler);
        this.webContentsHandlers.set(event, handlers);
      }),
      send: vi.fn(),
    };
    readonly isDestroyed = vi.fn(() => this.destroyed);
    readonly getBounds = vi.fn(() => ({ ...this.bounds }));
    readonly setBounds = vi.fn((bounds: Electron.Rectangle) => {
      this.bounds = { ...bounds };
    });
    readonly setMinimumSize = vi.fn();
    readonly setAlwaysOnTop = vi.fn();
    readonly moveTop = vi.fn();
    readonly show = vi.fn();
    readonly focus = vi.fn();
    readonly close = vi.fn(() => {
      this.handlers.get("close")?.({ preventDefault: vi.fn() });
    });
    readonly destroy = vi.fn(() => {
      this.destroyed = true;
      this.handlers.get("closed")?.();
    });
    readonly once = vi.fn((event: string, handler: Handler) => {
      this.handlers.set(event, handler);
    });
    readonly on = vi.fn((event: string, handler: Handler) => {
      this.handlers.set(event, handler);
    });
    readonly loadURL = vi.fn(async () => {
      this.webContentsHandlers
        .get("did-finish-load")
        ?.forEach((handler) => handler());
      this.handlers.get("ready-to-show")?.();
    });
    readonly loadFile = vi.fn(async () => {
      this.webContentsHandlers
        .get("did-finish-load")
        ?.forEach((handler) => handler());
      this.handlers.get("ready-to-show")?.();
    });

    constructor(options: Electron.BrowserWindowConstructorOptions) {
      this.options = options;
      this.bounds = {
        x: options.x ?? 0,
        y: options.y ?? 0,
        width: options.width ?? 0,
        height: options.height ?? 0,
      };
    }
  }

  return {
    MockBrowserWindow,
    windows: [] as MockBrowserWindow[],
    register: vi.fn<(accelerator: string, callback: () => unknown) => boolean>(
      () => true,
    ),
    unregister: vi.fn(),
  };
});

vi.mock("./window", () => windowMocks);
vi.mock("./file", () => fileMocks);
const copy = vi.hoisted(() => vi.fn(async () => "/notes/conflict.md"));
vi.mock("./document-write", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./document-write")>()),
  keepConflictCopy: copy,
}));

vi.mock("electron", () => ({
  app: {
    hide: vi.fn(),
  },
  BrowserWindow: class extends electronMocks.MockBrowserWindow {
    constructor(options: Electron.BrowserWindowConstructorOptions) {
      super(options);
      electronMocks.windows.push(this);
    }
  },
  globalShortcut: {
    register: electronMocks.register,
    unregister: electronMocks.unregister,
  },
  screen: {
    getCursorScreenPoint: vi.fn(() => ({ x: 100, y: 100 })),
    getDisplayNearestPoint: vi.fn(() => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
    })),
  },
}));

vi.mock("@electron-toolkit/utils", () => ({
  is: { dev: false },
}));

vi.mock("../../resources/icon.png?asset", () => ({
  default: "mock-icon.png",
}));

describe("quick editor floating window", () => {
  beforeEach(() => {
    disposeQuickEditorWindow();
    electronMocks.windows.length = 0;
    vi.clearAllMocks();
    electronMocks.register.mockReturnValue(true);
    windowMocks.getMainWindow.mockReturnValue(windowMocks.mainWindow);
    windowMocks.checkAndCloseWindow.mockImplementation(async (win) => {
      win.destroy();
    });
  });

  it("registers the global shortcut and opens the editor", () => {
    const result = configureQuickEditorGlobalShortcuts([
      "CmdOrCtrl+Alt+ArrowUp",
    ]);

    expect(result).toEqual({ success: true, failedKeys: [] });
    expect(electronMocks.register).toHaveBeenCalledWith(
      "CommandOrControl+Alt+Up",
      showQuickEditorWindow,
    );
  });

  it("creates a centered editor-only floating window", () => {
    const first = showQuickEditorWindow();
    const win = electronMocks.windows[0];

    expect(win.show).toHaveBeenCalledOnce();
    expect(win.focus).toHaveBeenCalledOnce();

    const second = showQuickEditorWindow();

    expect(first).toBe(second);
    expect(win.options).toMatchObject({
      x: 400,
      y: 240,
      width: 640,
      height: 420,
      minWidth: 80,
      minHeight: 80,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: false,
      hasShadow: true,
    });
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(
      true,
      process.platform === "win32" ? "pop-up-menu" : "floating",
    );
    expect(win.moveTop).toHaveBeenCalledTimes(2);
    expect(win.loadFile).toHaveBeenCalledWith(
      expect.stringMatching(/renderer[\\/]quick-editor\.html$/),
      { query: { window: "quick-editor" } },
    );
    expect(win.show).toHaveBeenCalledTimes(2);
    expect(win.focus).toHaveBeenCalledTimes(2);
  });

  it("uses the floating entry under the dev server base and keeps its query", () => {
    vi.stubEnv(
      "ELECTRON_RENDERER_URL",
      "http://localhost/base/index.html?layout=minimal",
    );
    const previous = is.dev;
    try {
      Object.assign(is, { dev: true });
      createQuickEditorWindow();
      expect(electronMocks.windows[0].loadURL).toHaveBeenCalledWith(
        "http://localhost/base/quick-editor.html?layout=minimal&window=quick-editor",
      );
    } finally {
      Object.assign(is, { dev: previous });
      vi.unstubAllEnvs();
    }
  });

  it("collapses upward and restores the previous height", async () => {
    vi.useFakeTimers();
    try {
      const win = createQuickEditorWindow();
      const nativeWindow = electronMocks.windows[0];
      nativeWindow.setBounds({ x: 320, y: 180, width: 520, height: 360 });
      nativeWindow.setBounds.mockClear();

      const collapse = setQuickEditorCollapsed(win, true);
      expect(nativeWindow.setMinimumSize).toHaveBeenCalledWith(80, 38);
      await vi.advanceTimersByTimeAsync(160);
      await expect(collapse).resolves.toBe(true);
      expect(nativeWindow.getBounds()).toEqual({
        x: 320,
        y: 180,
        width: 520,
        height: 38,
      });
      expect(getQuickEditorCollapsed(win)).toBe(true);

      const expand = setQuickEditorCollapsed(win, false);
      await vi.advanceTimersByTimeAsync(160);
      await expect(expand).resolves.toBe(false);
      expect(nativeWindow.getBounds()).toEqual({
        x: 320,
        y: 180,
        width: 520,
        height: 360,
      });
      expect(nativeWindow.setMinimumSize).toHaveBeenLastCalledWith(80, 80);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies reduced-motion collapse without animation frames", async () => {
    const win = createQuickEditorWindow();
    const nativeWindow = electronMocks.windows[0];
    nativeWindow.setBounds.mockClear();

    await expect(setQuickEditorCollapsed(win, true, true)).resolves.toBe(true);

    expect(nativeWindow.setBounds).toHaveBeenCalledTimes(1);
    expect(nativeWindow.getBounds()).toMatchObject({ height: 38 });
  });

  it("exits collapsed state only after vertical resize exceeds 100px", async () => {
    const win = createQuickEditorWindow();
    const nativeWindow = electronMocks.windows[0];

    await setQuickEditorCollapsed(win, true, true);
    nativeWindow.setMinimumSize.mockClear();
    nativeWindow.webContents.send.mockClear();

    const willResize = nativeWindow.handlers.get("will-resize");
    expect(willResize).toBeDefined();

    willResize?.(
      {},
      { ...nativeWindow.getBounds(), width: 720 },
      { edge: "right" },
    );
    expect(getQuickEditorCollapsed(win)).toBe(true);
    expect(nativeWindow.webContents.send).not.toHaveBeenCalled();

    willResize?.(
      {},
      { ...nativeWindow.getBounds(), height: 100 },
      { edge: "bottom" },
    );
    expect(getQuickEditorCollapsed(win)).toBe(true);
    expect(nativeWindow.webContents.send).not.toHaveBeenCalled();

    willResize?.(
      {},
      { ...nativeWindow.getBounds(), height: 101 },
      { edge: "bottom" },
    );
    expect(getQuickEditorCollapsed(win)).toBe(false);
    expect(nativeWindow.setMinimumSize).toHaveBeenCalledWith(80, 80);
    expect(nativeWindow.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.COLLAPSED_CHANGED,
      false,
    );
  });

  it("uses elapsed time when an animation frame is delayed", async () => {
    vi.useFakeTimers();
    let elapsed = 0;
    const now = vi.spyOn(Date, "now").mockImplementation(() => elapsed);
    let collapse: Promise<boolean> | undefined;
    try {
      const win = createQuickEditorWindow();
      const nativeWindow = electronMocks.windows[0];

      collapse = setQuickEditorCollapsed(win, true);
      elapsed = 1_000;
      await vi.advanceTimersByTimeAsync(16);

      expect(nativeWindow.getBounds()).toMatchObject({ height: 38 });
      await expect(collapse).resolves.toBe(true);
    } finally {
      await vi.runAllTimersAsync();
      await collapse;
      now.mockRestore();
      vi.useRealTimers();
    }
  });

  it("keeps collapse state and restore height isolated per window", async () => {
    const first = createQuickEditorWindow();
    const second = createQuickEditorWindow();
    electronMocks.windows[0].setBounds({
      x: 10,
      y: 20,
      width: 300,
      height: 240,
    });
    electronMocks.windows[1].setBounds({
      x: 40,
      y: 50,
      width: 280,
      height: 190,
    });

    await setQuickEditorCollapsed(first, true, true);

    expect(getQuickEditorCollapsed(first)).toBe(true);
    expect(getQuickEditorCollapsed(second)).toBe(false);
    expect(electronMocks.windows[0].getBounds()).toMatchObject({ height: 38 });
    expect(electronMocks.windows[1].getBounds()).toMatchObject({ height: 190 });

    await setQuickEditorCollapsed(first, false, true);
    expect(electronMocks.windows[0].getBounds()).toMatchObject({ height: 240 });
  });

  it("reuses an in-flight transition and clears it when destroyed", async () => {
    vi.useFakeTimers();
    try {
      const win = createQuickEditorWindow();
      const nativeWindow = electronMocks.windows[0];

      const firstRequest = setQuickEditorCollapsed(win, true);
      const duplicateRequest = setQuickEditorCollapsed(win, true);
      expect(duplicateRequest).toBe(firstRequest);

      win.destroy();
      await expect(firstRequest).resolves.toBe(false);
      expect(getQuickEditorCollapsed(win)).toBe(false);
      expect(nativeWindow.setBounds).not.toHaveBeenLastCalledWith(
        expect.objectContaining({ height: 38 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores collapse requests for windows outside the quick-editor set", async () => {
    const unrelated = new electronMocks.MockBrowserWindow({
      x: 1,
      y: 2,
      width: 300,
      height: 200,
    });

    await expect(
      setQuickEditorCollapsed(
        unrelated as unknown as Electron.BrowserWindow,
        true,
        true,
      ),
    ).resolves.toBe(false);
    expect(unrelated.setMinimumSize).not.toHaveBeenCalled();
    expect(unrelated.setBounds).not.toHaveBeenCalled();
  });

  it("creates additional independent floating editors with offset bounds", () => {
    const first = showQuickEditorWindow();
    const second = createQuickEditorWindow();

    expect(second).not.toBe(first);
    expect(electronMocks.windows).toHaveLength(2);
    expect(electronMocks.windows[1].options).toMatchObject({
      x: 428,
      y: 268,
      width: 640,
      height: 420,
    });

    returnToMainWindowFromQuickEditor(
      { content: "second draft", source: null },
      second,
    );

    expect(second.destroy).toHaveBeenCalledOnce();
    expect(first.destroy).not.toHaveBeenCalled();
    expect(consumePendingQuickEditorContent()).toEqual({
      content: "second draft",
      source: null,
    });
  });

  it("returns a floating editor to the main window that created it", () => {
    const otherMainWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      on: vi.fn(),
      removeListener: vi.fn(),
      webContents: { send: vi.fn() },
    } as unknown as Electron.BrowserWindow;
    const owner = windowMocks.mainWindow as unknown as Electron.BrowserWindow;
    const win = createQuickEditorWindow(
      { content: "owner draft", source: null },
      owner,
    );
    windowMocks.getMainWindow.mockReturnValue(otherMainWindow);

    returnToMainWindowFromQuickEditor(
      { content: "updated owner draft", source: null },
      win,
    );

    expect(owner.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.IMPORT_CONTENT,
    );
    expect(otherMainWindow.webContents.send).not.toHaveBeenCalled();
    expect(windowMocks.focusMainWindow).toHaveBeenCalledWith(owner);
    expect(consumePendingQuickEditorContent(otherMainWindow)).toBeNull();
    expect(consumePendingQuickEditorContent(owner)).toEqual({
      content: "updated owner draft",
      source: null,
    });
  });

  it("keeps live updates isolated between main-window owners", () => {
    const otherMainWindow = {
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      on: vi.fn(),
      removeListener: vi.fn(),
      webContents: { send: vi.fn() },
    } as unknown as Electron.BrowserWindow;
    const owner = windowMocks.mainWindow as unknown as Electron.BrowserWindow;
    const source = {
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/notes/readme.md",
    };
    const ownerWindow = createQuickEditorWindow(
      { content: "# Owner", source },
      owner,
    );
    const otherWindow = createQuickEditorWindow(
      { content: "# Other", source },
      otherMainWindow,
    );
    vi.mocked(ownerWindow.webContents.send).mockClear();
    vi.mocked(otherWindow.webContents.send).mockClear();

    syncQuickEditorContent({ content: "# Owner update", source }, owner);

    expect(ownerWindow.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
      { content: "# Owner update", source },
    );
    expect(otherWindow.webContents.send).not.toHaveBeenCalled();
  });

  it("publishes only the owner's tab IDs until the final associated window closes", () => {
    const source = { groupId: "group-1", tabId: "tab-1", filePath: null };
    const other = {
      ...windowMocks.mainWindow,
      webContents: { send: vi.fn() },
    } as unknown as Electron.BrowserWindow;
    const send = windowMocks.mainWindow.webContents.send;
    const channel = IPC_CHANNELS.QUICK_EDITOR.LINKED_TABS;
    createQuickEditorWindow(
      { source: { ...source, tabId: "other" }, content: "" },
      other,
    );
    expect(send).not.toHaveBeenCalled();
    const first = createQuickEditorWindow({ source, content: "test" });
    const second = createQuickEditorWindow({ source, content: "test" });
    expect(send).toHaveBeenLastCalledWith(channel, ["tab-1"]);
    first.destroy();
    expect(send).toHaveBeenLastCalledWith(channel, ["tab-1"]);
    second.destroy();
    expect(send).toHaveBeenLastCalledWith(channel, []);
    expect(other.webContents.send).toHaveBeenCalledExactlyOnceWith(channel, [
      "other",
    ]);
  });

  it("sends initial content only to the floating editor that owns it", () => {
    createQuickEditorWindow({ content: "# First draft", source: null });
    createQuickEditorWindow({ content: "# Second draft", source: null });

    expect(electronMocks.windows[0].loadFile).toHaveBeenCalledWith(
      expect.stringContaining("quick-editor.html"),
      { query: { window: "quick-editor", initial: "1" } },
    );

    expect(electronMocks.windows[0].webContents.send).toHaveBeenCalledWith(
      "quick-editor:initial-content",
      { content: "# First draft", source: null },
    );
    expect(electronMocks.windows[1].webContents.send).toHaveBeenCalledWith(
      "quick-editor:initial-content",
      { content: "# Second draft", source: null },
    );
  });

  it("broadcasts source-tab edits to every associated floating editor", async () => {
    const source = {
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/notes/readme.md",
    };
    const content = { content: "# Updated", source };
    createQuickEditorWindow({ content: "# Initial", source });
    createQuickEditorWindow({ content: "# Initial", source });

    syncQuickEditorContent(content);

    expect(electronMocks.windows[0].webContents.send).toHaveBeenCalledWith(
      "quick-editor:content-updated",
      content,
    );
    expect(electronMocks.windows[1].webContents.send).toHaveBeenCalledWith(
      "quick-editor:content-updated",
      content,
    );
  });

  it.each([true, false])(
    "merges concurrently edited regions before saving (owner first=%s)",
    async (ownerFirst) => {
      const source = {
        groupId: "g",
        tabId: "t",
        filePath: "/notes/concurrent.md",
      };
      const owner = windowMocks.mainWindow as unknown as Electron.BrowserWindow;
      const base = "# Title\n\n| Item | 1 |";
      const a = base.replace("Title", "Title-main");
      const b = base.replace("1", "12");
      const both = a.replace("1", "12");
      const win = createQuickEditorWindow({ content: base, source }, owner);
      const main = () =>
        syncQuickEditorContent(
          { content: a, source, baseContent: base },
          owner,
        );
      const floating = () =>
        syncQuickEditorContent({ content: b, source, baseContent: base }, win);
      if (ownerFirst) {
        main();
        floating();
      } else {
        floating();
        main();
      }
      await saveEditorDocument(owner, source.filePath, a, base);
      expect(fileMocks.writeFileContent).toHaveBeenLastCalledWith(
        source.filePath,
        both,
        expect.any(String),
      );
      expect(win.webContents.send).toHaveBeenCalledWith(
        IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
        expect.objectContaining({ content: both, baseContent: b }),
      );
      expect(owner.webContents.send).toHaveBeenCalledWith(
        IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
        expect.objectContaining({ content: both, baseContent: a }),
      );
      expect(copy).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    "saves a collision copy before resolving either sender (owner first=%s)",
    async (ownerFirst) => {
      const source = {
        groupId: "g",
        tabId: "t",
        filePath: "/notes/overlap.md",
      };
      const owner = windowMocks.mainWindow as unknown as Electron.BrowserWindow;
      const win = createQuickEditorWindow({ content: "1", source }, owner);
      const send = (sender: Electron.BrowserWindow, content: string) =>
        syncQuickEditorContent({ content, source, baseContent: "1" }, sender);
      send(ownerFirst ? owner : win, "12");
      send(ownerFirst ? win : owner, "13");
      await saveEditorDocument(owner, source.filePath, "12", "1");
      expect(copy).toHaveBeenCalledWith(source.filePath, "13");
      expect(fileMocks.writeFileContent).toHaveBeenLastCalledWith(
        source.filePath,
        "12",
        expect.any(String),
      );
      expect(owner.webContents.send).toHaveBeenCalledWith(
        IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
        expect.objectContaining({
          recovery: true,
          content: "13",
          conflictPath: "/notes/conflict.md",
        }),
      );
      expect((ownerFirst ? win : owner).webContents.send).toHaveBeenCalledWith(
        IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
        expect.objectContaining({ content: "12", baseContent: "13" }),
      );
    },
  );

  it.each(["13", ""])(
    "protects an orphaned conflict as an independent draft when its copy fails (%j)",
    async (value) => {
      const source = { groupId: "g", tabId: "t", filePath: "/notes/orphan.md" };
      const owner = windowMocks.mainWindow as unknown as Electron.BrowserWindow;
      const peer = createQuickEditorWindow({ content: "1", source }, owner);
      const win = createQuickEditorWindow({ content: "1", source }, owner);
      syncQuickEditorContent({ source, content: "12", baseContent: "1" }, peer);
      await flushQuickEditorContent(source);
      windowMocks.mainWindow.isDestroyed.mockReturnValue(true);
      try {
        copy.mockRejectedValueOnce(new Error("read-only directory"));
        syncQuickEditorContent(
          { source, content: value, baseContent: "1" },
          win,
        );
        await vi.waitFor(() =>
          expect(copy).toHaveBeenCalledWith(source.filePath, value),
        );
        fileMocks.saveAsDialog.mockResolvedValueOnce({
          code: 1,
          data: { filePath: "/notes/saved-copy.md" },
        });
        const result = await saveQuickEditorContent(value, win);
        expect(result.data?.source.filePath).toBe("/notes/saved-copy.md");
        expect(win.webContents.send).toHaveBeenCalledWith(
          IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED,
          expect.objectContaining({
            filePath: null,
            temporaryTitle: "冲突副本",
            isConflictDraft: true,
          }),
        );
        expect(fileMocks.saveAsDialog).toHaveBeenCalledWith(
          win,
          value,
          "冲突副本",
        );
        syncQuickEditorContent(
          { source, content: "124", baseContent: "12" },
          peer,
        );
        await flushQuickEditorContent(source);
        expect(fileMocks.writeFileContent).toHaveBeenLastCalledWith(
          source.filePath,
          "124",
          "12",
        );
      } finally {
        windowMocks.mainWindow.isDestroyed.mockReturnValue(false);
      }
    },
  );

  it("does not write a clean, detached floating editor on close", async () => {
    const source = { groupId: "g", tabId: "t", filePath: "/notes/clean.md" };
    const win = createQuickEditorWindow({ source, content: "old" });
    detachQuickEditorSource(source);
    vi.mocked(win.webContents.executeJavaScript).mockResolvedValue(null);
    win.close();
    await vi.waitFor(() => expect(win.destroy).toHaveBeenCalledOnce());
    expect(fileMocks.writeFileContent).not.toHaveBeenCalled();
  });

  it.each([null, "/notes/old.md"])(
    "follows Save As from %s even when the content is identical",
    async (oldPath) => {
      const previousSource = { groupId: "g", tabId: "t", filePath: oldPath };
      const source = { ...previousSource, filePath: "/notes/now.md" };
      const owner = windowMocks.mainWindow as unknown as Electron.BrowserWindow;
      const win = createQuickEditorWindow(
        { source: previousSource, content: "same" },
        owner,
      );
      syncQuickEditorContent(
        {
          previousSource,
          source,
          content: "same",
          baseContent: "same",
          diskContent: "same",
        },
        owner,
      );
      expect(win.webContents.send).toHaveBeenCalledWith(
        IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED,
        source,
      );
      syncQuickEditorContent(
        { source: previousSource, baseContent: "same", content: "changed" },
        win,
      );
      await flushQuickEditorContent(source);
      expect(fileMocks.writeFileContent).toHaveBeenCalledExactlyOnceWith(
        source.filePath,
        "changed",
        "same",
      );
    },
  );

  it("writes associated floating-editor updates to the real source file", async () => {
    const source = {
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/notes/readme.md",
    };
    const win = createQuickEditorWindow({ content: "# Initial", source });

    syncQuickEditorContent(
      { content: "# Updated in floating editor", source },
      win,
    );

    await vi.waitFor(() => {
      expect(fileMocks.writeFileContent).toHaveBeenCalledWith(
        "/notes/readme.md",
        "# Updated in floating editor",
        "# Initial",
      );
    });
  });

  it.each([false, true])(
    "persists both owners' interleaved snapshots for the same physical file (overlap=%s)",
    async (overlap) => {
      const { writeDocument } =
        await vi.importActual<typeof import("./document-write")>(
          "./document-write",
        );
      const directory = await fs.mkdtemp(
        join(tmpdir(), "keep-notes-floating-"),
      );
      const filePath = join(directory, "shared.md");
      const source = { groupId: "g", tabId: "t", filePath };
      const other = {
        ...windowMocks.mainWindow,
        webContents: { send: vi.fn() },
      } as unknown as Electron.BrowserWindow;
      const base = "# 标题\n\n正文\n";
      const first = createQuickEditorWindow({ source, content: base });
      const second = createQuickEditorWindow({ source, content: base }, other);
      const unsaved = createQuickEditorWindow({
        source: { ...source, tabId: "pending" },
        content: base + "尚未写入",
        diskContent: base,
      });
      const unrelated = createQuickEditorWindow({
        source: { ...source, tabId: "older" },
        content: "更早的快照",
      });
      try {
        await fs.writeFile(filePath, base);
        fileMocks.writeFileContent.mockImplementation(writeDocument);
        // 同一轮事件里先后到达 A、B、A2，A2 只能替换 A 所在会话的待写版本。
        const title = base.replace("标题", "标题 A");
        syncQuickEditorContent(
          { source, baseContent: base, content: title },
          first,
        );
        const peerText = overlap
          ? base.replace("标题", "标题 B")
          : base.replace("正文", "正文 B");
        syncQuickEditorContent(
          { source, baseContent: base, content: peerText },
          second,
        );
        syncQuickEditorContent(
          { source, baseContent: title, content: title.replace("A", "A2") },
          first,
        );
        await flushQuickEditorContent(source);
        const disk = await fs.readFile(filePath, "utf8");
        const names = await fs.readdir(directory);
        const channel = IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED;
        expect(second.webContents.send).toHaveBeenCalledWith(
          channel,
          expect.objectContaining({
            content: disk,
            diskContent: disk,
            baseContent: overlap ? title : title.replace("正文", "正文 B"),
          }),
        );
        for (const win of [unsaved, unrelated]) {
          expect(win.webContents.send).not.toHaveBeenCalledWith(
            channel,
            expect.anything(),
          );
        }
        if (overlap) {
          expect(disk).toBe("# 标题 A2\n\n正文\n");
          const copyName = names.find((name) => name.includes("冲突副本"));
          expect(copyName).toBeDefined();
          expect(await fs.readFile(join(directory, copyName!), "utf8")).toBe(
            peerText,
          );
          expect(other.webContents.send).toHaveBeenCalledWith(
            IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
            expect.objectContaining({ recovery: true, content: peerText }),
          );
        } else {
          expect(disk).toBe("# 标题 A2\n\n正文 B\n");
          expect(names).toEqual(["shared.md"]);
          expect(other.webContents.send).toHaveBeenCalledWith(
            IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE,
            expect.objectContaining({
              savedContent: expect.stringContaining("正文 B"),
            }),
          );
        }
      } finally {
        fileMocks.writeFileContent.mockReset();
        await fs.rm(directory, { force: true, recursive: true });
      }
    },
  );

  it("isolates a failed save from another window editing a separate version of the file", async () => {
    const source = { groupId: "g", tabId: "a", filePath: "/notes/versions.md" };
    const other = { ...source, tabId: "b" };
    const first = createQuickEditorWindow({ source, content: "base" });
    const second = createQuickEditorWindow({ source: other, content: "base" });
    fileMocks.writeFileContent.mockRejectedValueOnce(new Error("disk full"));
    syncQuickEditorContent({ source, content: "first" }, first);
    await expect(flushQuickEditorContent(source)).rejects.toThrow("disk full");
    syncQuickEditorContent({ source: other, content: "second" }, second);
    await flushQuickEditorContent(other, second);
    const channel = IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE;
    expect(second.webContents.send).not.toHaveBeenCalledWith(
      channel,
      expect.objectContaining({ error: "disk full" }),
    );
    expect(first.webContents.send).not.toHaveBeenCalledWith(
      channel,
      expect.objectContaining({ error: null }),
    );
    fileMocks.saveAsDialog.mockResolvedValueOnce({
      code: 1,
      data: { filePath: "/notes/first-recovered.md" },
    });
    expect((await saveQuickEditorContent("first", first)).data?.filePath).toBe(
      "/notes/first-recovered.md",
    );
    expect(fileMocks.writeFileContent).toHaveBeenCalledTimes(2);
  });

  it("confirms only the latest completed write to its originating main window", async () => {
    const source = { groupId: "g", tabId: "t", filePath: "/notes/save.md" };
    const other = {
      ...windowMocks.mainWindow,
      webContents: { send: vi.fn() },
    } as unknown as Electron.BrowserWindow;
    const win = createQuickEditorWindow({ source, content: "original" });
    createQuickEditorWindow({ source, content: "other" }, other);
    const channel = IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE;
    const send = windowMocks.mainWindow.webContents.send;
    let finish!: () => void;
    fileMocks.writeFileContent.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined);
        }),
    );
    syncQuickEditorContent({ source, content: "first" }, win);
    syncQuickEditorContent({ source, content: "" }, win);
    expect(send).not.toHaveBeenCalledWith(channel, expect.anything());
    finish();
    await flushQuickEditorContent(source);
    expect(send.mock.calls.filter(([event]) => event === channel)).toEqual([
      [channel, { filePath: source.filePath, error: null, savedContent: "" }],
    ]);
    expect(other.webContents.send).not.toHaveBeenCalledWith(
      channel,
      expect.anything(),
    );
  });

  it("keeps detached floating-editor updates out of the main window", async () => {
    const source = {
      groupId: "group-1",
      tabId: "tab-1",
      filePath: "/notes/readme.md",
    };
    const win = createQuickEditorWindow({ content: "# Initial", source });
    windowMocks.mainWindow.webContents.send.mockClear();

    detachQuickEditorSource(source);
    syncQuickEditorContent(
      { content: "# Updated after closing the tab", source },
      win,
    );

    await flushQuickEditorContent(source);
    expect(windowMocks.mainWindow.webContents.send).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(fileMocks.writeFileContent).toHaveBeenCalledWith(
        "/notes/readme.md",
        "# Updated after closing the tab",
        "# Initial",
      );
    });
  });

  it("cleans up a closed window without reading its destroyed webContents", () => {
    const win = createQuickEditorWindow({ content: "# Draft", source: null });
    const nativeWindow = electronMocks.windows[0];

    Object.defineProperty(nativeWindow.webContents, "id", {
      get: () => {
        throw new Error("Object has been destroyed");
      },
    });

    expect(() => win.destroy()).not.toThrow();
  });

  it("checks unsaved content before closing", async () => {
    const win = showQuickEditorWindow();

    win.close();

    await vi.waitFor(() => {
      expect(windowMocks.checkAndCloseWindow).toHaveBeenCalledWith(
        win,
        expect.any(Function),
      );
    });
  });

  it("does not hide the main application when closing a visible floating editor", async () => {
    const win = showQuickEditorWindow();

    win.close();

    await vi.waitFor(() => expect(win.destroy).toHaveBeenCalledOnce());
    expect(app.hide).not.toHaveBeenCalled();
  });

  it("keeps the application hidden when the main window was hidden first", async () => {
    windowMocks.mainWindow.isVisible.mockReturnValue(false);
    const win = showQuickEditorWindow();

    win.close();

    await vi.waitFor(() => expect(win.destroy).toHaveBeenCalledOnce());
    expect(app.hide).toHaveBeenCalledOnce();
  });

  it("closes a source-linked editor without showing the unsaved-content prompt", () => {
    const win = createQuickEditorWindow({
      content: "# Synced note",
      source: {
        groupId: "group-1",
        tabId: "tab-1",
        filePath: "/notes/synced.md",
      },
    });

    win.close();

    expect(windowMocks.checkAndCloseWindow).not.toHaveBeenCalled();
  });

  it("checks unsaved content before closing an editor linked to an untitled tab", async () => {
    const win = createQuickEditorWindow({
      content: "# Unsaved note",
      source: {
        groupId: "group-1",
        tabId: "tab-1",
        filePath: null,
      },
    });

    win.close();

    await vi.waitFor(() => {
      expect(windowMocks.checkAndCloseWindow).toHaveBeenCalledWith(
        win,
        expect.any(Function),
      );
    });
  });

  it("saves an untitled floating editor with its temporary title and links the new file", async () => {
    const win = createQuickEditorWindow({
      content: "# Unsaved note",
      source: {
        groupId: "group-1",
        tabId: "tab-1",
        filePath: null,
        temporaryTitle: "会议记录",
      },
    });
    fileMocks.saveAsDialog.mockResolvedValue({
      code: 1,
      data: { filePath: "C:\\notes\\会议记录.md" },
    });

    await expect(
      saveQuickEditorContent("# Saved note", win),
    ).resolves.toMatchObject({
      code: 1,
      data: {
        filePath: "C:\\notes\\会议记录.md",
        source: {
          groupId: "group-1",
          tabId: "tab-1",
          filePath: "C:\\notes\\会议记录.md",
        },
      },
    });
    expect(fileMocks.saveAsDialog).toHaveBeenCalledWith(
      win,
      "# Saved note",
      "会议记录",
    );
    expect(windowMocks.mainWindow.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
      expect.objectContaining({
        content: "# Saved note",
        source: expect.objectContaining({
          filePath: "C:\\notes\\会议记录.md",
        }),
      }),
    );

    win.close();
    expect(windowMocks.checkAndCloseWindow).not.toHaveBeenCalled();
  });

  it("imports the draft and returns without opening the close confirmation", () => {
    const win = showQuickEditorWindow();

    returnToMainWindowFromQuickEditor(
      { content: "quick draft", source: null },
      win,
    );

    expect(windowMocks.mainWindow.webContents.send).toHaveBeenCalledWith(
      "quick-editor:import-content",
    );
    expect(consumePendingQuickEditorContent()).toEqual({
      content: "quick draft",
      source: null,
    });
    expect(consumePendingQuickEditorContent()).toBeNull();
    expect(windowMocks.checkAndCloseWindow).not.toHaveBeenCalled();
    expect(win.destroy).toHaveBeenCalledOnce();
    expect(windowMocks.focusMainWindow).toHaveBeenCalledOnce();
  });

  it("keeps the quick editor open when no main application is available", () => {
    windowMocks.getMainWindow.mockReturnValue(null);
    const win = showQuickEditorWindow();

    returnToMainWindowFromQuickEditor(
      { content: "quick draft", source: null },
      win,
    );

    expect(win.destroy).not.toHaveBeenCalled();
    expect(windowMocks.focusMainWindow).not.toHaveBeenCalled();
    expect(consumePendingQuickEditorContent()).toBeNull();
  });

  it("retargets a linked floating editor after a file or parent directory move", async () => {
    const source = {
      groupId: "group",
      tabId: "tab",
      filePath: "/notes/old/a.md",
    };
    const win = createQuickEditorWindow(
      { content: "original", source },
      windowMocks.mainWindow as unknown as Electron.BrowserWindow,
    );
    await moveFilePath("/notes/old", "/notes/new", async () => {});
    syncQuickEditorContent({ content: "latest", source }, win);
    expect(fileMocks.writeFileContent).toHaveBeenCalledWith(
      "/notes/new/a.md",
      "latest",
      "original",
    );
    expect(win.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED,
      expect.objectContaining({ filePath: "/notes/new/a.md" }),
    );
  });

  it.each([true, false])(
    "buffers new snapshots while a path move is pending (success=%s)",
    async (success) => {
      const source = {
        groupId: "group",
        tabId: "tab",
        filePath: "/notes/old.md",
      };
      const win = createQuickEditorWindow(
        { content: "original", source },
        windowMocks.mainWindow as unknown as Electron.BrowserWindow,
      );
      const peer = { ...source, tabId: "peer" };
      const second = createQuickEditorWindow({
        content: "original",
        source: peer,
      });
      let finishMove!: () => void;
      let enteredMove!: () => void;
      const entered = new Promise<void>((resolve) => {
        enteredMove = resolve;
      });
      const waiting = new Promise<void>((resolve) => {
        finishMove = resolve;
      });
      const moving = moveFilePath(
        "/notes/old.md",
        "/notes/new.md",
        async () => {
          enteredMove();
          await waiting;
          if (!success) throw new Error("rename failed");
        },
      );
      const completion = moving.catch(() => {});
      await entered;
      syncQuickEditorContent({ content: "during rename", source }, win);
      syncQuickEditorContent({ content: "second edit", source: peer }, second);
      expect(fileMocks.writeFileContent).not.toHaveBeenCalled();
      const flush = flushQuickEditorContent(source, win);
      finishMove();
      await completion;
      await flush;
      expect(fileMocks.writeFileContent).toHaveBeenCalledWith(
        success ? "/notes/new.md" : "/notes/old.md",
        "second edit",
        "original",
      );
      expect(fileMocks.writeFileContent).toHaveBeenCalledWith(
        success ? "/notes/new.md" : "/notes/old.md",
        "during rename",
        "original",
      );
    },
  );

  it("reports failed writes and retries the retained latest snapshot", async () => {
    const source = {
      groupId: "group",
      tabId: "tab",
      filePath: "/notes/failure.md",
    };
    const win = createQuickEditorWindow(
      { content: "original", source },
      windowMocks.mainWindow as unknown as Electron.BrowserWindow,
    );
    fileMocks.writeFileContent.mockRejectedValueOnce(new Error("disk full"));
    syncQuickEditorContent({ content: "latest unsaved", source }, win);
    await expect(flushQuickEditorContent(source)).rejects.toThrow("disk full");
    expect(windowMocks.mainWindow.webContents.send).not.toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE,
      expect.anything(),
    );
    expect(win.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE,
      { filePath: source.filePath, error: "disk full" },
    );
    await expect(flushQuickEditorContent(source)).resolves.toBeUndefined();
    expect(windowMocks.mainWindow.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE,
      {
        filePath: source.filePath,
        error: null,
        savedContent: "latest unsaved",
      },
    );
    expect(fileMocks.writeFileContent).toHaveBeenLastCalledWith(
      source.filePath,
      "latest unsaved",
      "original",
    );
    expect(win.webContents.send).toHaveBeenLastCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE,
      { filePath: source.filePath, error: null },
    );
  });

  it("allows a failed linked snapshot to be saved to a new file without retrying the missing path", async () => {
    const source = { groupId: "g", tabId: "t", filePath: "/notes/moved.md" };
    const win = createQuickEditorWindow({ content: "old", source });
    fileMocks.writeFileContent.mockRejectedValueOnce(new Error("missing"));
    syncQuickEditorContent(
      { source, content: "kept", baseContent: "old" },
      win,
    );
    await expect(flushQuickEditorContent(source)).rejects.toThrow("missing");
    fileMocks.saveAsDialog.mockResolvedValueOnce({
      code: 1,
      data: { filePath: "/notes/recovered.md" },
    });
    const result = await saveQuickEditorContent("kept", win);
    expect(result.data?.source.filePath).toBe("/notes/recovered.md");
    await flushQuickEditorContent(source);
    expect(fileMocks.writeFileContent).toHaveBeenCalledOnce();
    syncQuickEditorContent(
      { source, content: "kept!", baseContent: "kept" },
      win,
    );
    await flushQuickEditorContent(result.data?.source);
    expect(fileMocks.writeFileContent).toHaveBeenLastCalledWith(
      "/notes/recovered.md",
      "kept!",
      "kept",
    );
  });

  it("keeps a linked window open if its final snapshot cannot be saved", async () => {
    const source = {
      groupId: "group",
      tabId: "tab",
      filePath: "/notes/close-failure.md",
    };
    const win = createQuickEditorWindow(
      { content: "original", source },
      windowMocks.mainWindow as unknown as Electron.BrowserWindow,
    );
    fileMocks.writeFileContent.mockRejectedValueOnce(new Error("disk full"));
    win.close();
    await vi.waitFor(() =>
      expect(win.webContents.send).toHaveBeenCalledWith(
        IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE,
        expect.objectContaining({ error: "disk full" }),
      ),
    );
    expect(win.destroy).not.toHaveBeenCalled();
    win.close();
    await vi.waitFor(() => expect(win.destroy).toHaveBeenCalledOnce());
    expect(fileMocks.writeFileContent).toHaveBeenLastCalledWith(
      source.filePath,
      "latest snapshot",
      "original",
    );
  });

  it("waits for linked writes and verifies the latest main-window content without writing a stale copy", async () => {
    const source = { groupId: "g", tabId: "t", filePath: "/notes/linked.md" };
    const win = createQuickEditorWindow({ source, content: "old" });
    let finish!: () => void;
    fileMocks.writeFileContent.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined);
        }),
    );
    syncQuickEditorContent({ source, content: "latest snapshot" }, win);
    const ready = vi.fn();
    const pending = prepareQuickEditorsForUpdate(
      getQuickEditorWindowsForUpdate(),
    ).then((verify) => {
      ready();
      return verify;
    });
    await vi.waitFor(() =>
      expect(win.webContents.executeJavaScript).toHaveBeenCalled(),
    );
    expect(ready).not.toHaveBeenCalled();
    finish();
    const verify = await pending;
    const read = electronMocks.windows[0].webContents.executeJavaScript;
    read.mockResolvedValue("newer main window edit");
    fileMocks.readFileContent
      .mockResolvedValueOnce("latest snapshot")
      .mockResolvedValueOnce("newer main window edit");
    expect(await verify()).toBe(false);
    expect(await verify()).toBe(true);
    expect(fileMocks.writeFileContent).toHaveBeenCalledOnce();
    expect(fileMocks.saveAsDialog).not.toHaveBeenCalled();
    expect(win.destroy).not.toHaveBeenCalled();
  });

  it("saves one shared draft only once and preserves its association when a later save is canceled", async () => {
    const source = {
      groupId: "g",
      tabId: "t",
      filePath: null,
      temporaryTitle: "会议",
    };
    const first = createQuickEditorWindow({
      source,
      content: "latest snapshot",
    });
    const second = createQuickEditorWindow({
      source,
      content: "latest snapshot",
    });
    const last = createQuickEditorWindow();
    const filePath = "/notes/new.md";
    fileMocks.saveAsDialog
      .mockResolvedValueOnce({ code: 1, data: { filePath } })
      .mockResolvedValueOnce({ code: 0 });
    const windows = getQuickEditorWindowsForUpdate();
    expect(windows).toEqual([first, second, last]);
    await expect(prepareQuickEditorsForUpdate(windows)).rejects.toThrow(
      "已取消安装",
    );
    expect(fileMocks.saveAsDialog).toHaveBeenCalledTimes(2);
    expect(fileMocks.saveAsDialog).toHaveBeenNthCalledWith(
      1,
      first,
      "latest snapshot",
      "会议",
    );
    expect(fileMocks.saveAsDialog).toHaveBeenNthCalledWith(
      2,
      last,
      "latest snapshot",
      undefined,
    );
    expect(first.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED,
      expect.objectContaining({ filePath }),
    );
    expect(windowMocks.mainWindow.webContents.send).toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
      expect.objectContaining({
        source: expect.objectContaining({ filePath }),
      }),
    );
    for (const win of windows) expect(win.destroy).not.toHaveBeenCalled();
    electronMocks.windows[2].webContents.executeJavaScript.mockResolvedValue(
      "",
    );
    fileMocks.readFileContent.mockResolvedValue("latest snapshot");
    const verify = await prepareQuickEditorsForUpdate(windows);
    expect(await verify()).toBe(true);
    electronMocks.windows[2].webContents.executeJavaScript.mockResolvedValue(
      "new draft",
    );
    expect(await verify()).toBe(false);
    expect(fileMocks.saveAsDialog).toHaveBeenCalledTimes(2);
  });

  it("aborts the update when a draft changed during Save As or its save failed", async () => {
    const win = createQuickEditorWindow();
    fileMocks.saveAsDialog
      .mockResolvedValueOnce({ code: 0, message: "保存失败" })
      .mockResolvedValueOnce({ code: 1, data: { filePath: "/notes/a.md" } });
    await expect(prepareQuickEditorsForUpdate([win])).rejects.toThrow(
      "保存失败",
    );
    electronMocks.windows[0].webContents.executeJavaScript
      .mockResolvedValueOnce("old")
      .mockResolvedValueOnce("new");
    await expect(prepareQuickEditorsForUpdate([win])).rejects.toThrow("变化");
    expect(win.webContents.send).not.toHaveBeenCalledWith(
      IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED,
      expect.anything(),
    );
    expect(win.destroy).not.toHaveBeenCalled();
  });

  it("keeps the floating editor open after a failed linked write and retries on the next installation", async () => {
    const source = { groupId: "g", tabId: "t", filePath: "/notes/linked.md" };
    const win = createQuickEditorWindow({ source, content: "old" });
    fileMocks.writeFileContent
      .mockRejectedValueOnce(new Error("failed"))
      .mockRejectedValueOnce(new Error("failed"));
    syncQuickEditorContent({ source, content: "latest snapshot" }, win);
    await expect(prepareQuickEditorsForUpdate([win])).rejects.toThrow(
      "浮窗文件保存失败",
    );
    expect(win.destroy).not.toHaveBeenCalled();
    fileMocks.readFileContent.mockResolvedValueOnce("latest snapshot");
    const verify = await prepareQuickEditorsForUpdate([win]);
    expect(await verify()).toBe(true);
  });

  it("blocks closing while preparing and bypasses ordinary close prompts only for the approved update", () => {
    const win = createQuickEditorWindow();
    const guard = guardUpdateWindows([win]);
    const close = electronMocks.windows[0].handlers.get("close")!;
    const event = { preventDefault: vi.fn() };
    try {
      close(event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      guard.allowQuit();
      close(event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(windowMocks.checkAndCloseWindow).not.toHaveBeenCalled();
    } finally {
      guard.release();
    }
    close(event);
    expect(windowMocks.checkAndCloseWindow).toHaveBeenCalledOnce();
  });

  it("waits for a returned draft to reach the main window", async () => {
    const win = createQuickEditorWindow();
    returnToMainWindowFromQuickEditor(
      { content: "new draft", source: null },
      win,
    );
    const verify = await prepareQuickEditorsForUpdate(
      getQuickEditorWindowsForUpdate(),
    );
    expect(await verify()).toBe(false);
    expect(consumePendingQuickEditorContent()).toMatchObject({
      content: "new draft",
    });
    expect(await verify()).toBe(true);
  });
});
