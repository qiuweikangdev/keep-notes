import fs from "node:fs";
import type { WindowOpenTarget } from "../shared/types";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardUpdateWindows } from "./update-window-guard";
import {
  checkAndCloseWindow,
  createWindow,
  focusMainWindow,
  openMarkdownFileInCurrentWindow,
  openPathInNewWindow,
  resolveWindowOpenTarget,
  saveAndClose,
} from "./window";

const electronMocks = vi.hoisted(() => ({
  showMessageBox: vi.fn(),
  showSaveDialog: vi.fn(),
  focusApp: vi.fn(),
  isPackaged: true,
}));
const getCachedDirtyState = vi.hoisted(() => vi.fn(() => false));

function createRendererExecutor(renderer: Record<string, unknown>) {
  return vi.fn(async (script: string) => {
    return Function("window", `"use strict"; return (${script});`)(renderer);
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });

  return { promise, resolve };
}

type CloseHandler = (event: {
  preventDefault: ReturnType<typeof vi.fn>;
}) => Promise<void> | void;

function getCloseHandler(win: Electron.BrowserWindow): CloseHandler {
  const on = win.on as unknown as {
    mock: { calls: Array<[string, CloseHandler]> };
  };
  const registration = on.mock.calls.find(([event]) => event === "close");

  if (!registration) throw new Error("Close handler was not registered");
  return registration[1];
}

const BrowserWindowMock = vi.hoisted(() =>
  vi.fn(function BrowserWindow(
    options: Electron.BrowserWindowConstructorOptions,
  ) {
    return {
      options,
      webContents: {
        isDevToolsOpened: vi.fn(() => false),
        openDevTools: vi.fn(),
        isLoadingMainFrame: vi.fn(() => false),
        once: vi.fn(),
        setWindowOpenHandler: vi.fn(),
        send: vi.fn(),
      },
      on: vi.fn(),
      once: vi.fn(),
      loadFile: vi.fn(),
      loadURL: vi.fn(),
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      destroy: vi.fn(),
      restore: vi.fn(),
      show: vi.fn(),
      moveTop: vi.fn(),
      focus: vi.fn(),
    };
  }),
);

vi.mock("electron", () => ({
  BrowserWindow: BrowserWindowMock,
  app: {
    get isPackaged() {
      return electronMocks.isPackaged;
    },
    focus: electronMocks.focusApp,
  },
  shell: { openExternal: vi.fn() },
  dialog: electronMocks,
}));

vi.mock("@electron-toolkit/utils", () => ({
  is: { dev: false },
}));

vi.mock("./shortcuts", () => ({
  registerWindowShortcuts: vi.fn(),
}));

vi.mock("./ipc/editor.ipc", () => ({
  getCachedDirtyState,
}));

vi.mock("../../resources/icon.png?asset", () => ({
  default: "mock-icon.png",
}));

describe("resolveWindowOpenTarget", () => {
  it("uses the clicked folder as the new workspace root", async () => {
    const target = "/workspace/notes";

    const result = await resolveWindowOpenTarget(
      target,
      vi.fn(async () => ({
        isDirectory: () => true,
        isFile: () => false,
      })) as any,
    );

    expect(result).toEqual<WindowOpenTarget>({
      rootPath: target,
    });
  });

  it("opens files in a new window with their parent folder as workspace", async () => {
    const filePath = "/workspace/notes/daily.md";

    const result = await resolveWindowOpenTarget(
      filePath,
      vi.fn(async () => ({
        isDirectory: () => false,
        isFile: () => true,
      })) as any,
    );

    expect(result).toEqual<WindowOpenTarget>({
      rootPath: path.dirname(filePath),
      filePath,
    });
  });
});

describe("createWindow", () => {
  it("can preload the main window without showing it", () => {
    const win = createWindow(undefined, { show: false });
    const on = win.on as unknown as {
      mock: { calls: Array<[string, () => void]> };
    };
    const readyToShow = on.mock.calls.find(
      ([event]) => event === "ready-to-show",
    )?.[1];

    expect(readyToShow).toBeTypeOf("function");
    readyToShow?.();
    expect(win.show).not.toHaveBeenCalled();
  });

  it("configures the app icon for the current platform", () => {
    createWindow();

    const [options] = BrowserWindowMock.mock.calls[0];

    if (process.platform === "darwin") {
      expect(options).not.toHaveProperty("icon");
      return;
    }

    expect(options).toEqual(
      expect.objectContaining({
        icon: "mock-icon.png",
      }),
    );
  });

  it("configures the window surface for native material and rounded corners", () => {
    createWindow();

    const [options] = BrowserWindowMock.mock.calls[0];

    if (process.platform === "darwin") {
      expect(options).toEqual(
        expect.objectContaining({
          backgroundColor: "#00000000",
          transparent: true,
          vibrancy: "sidebar",
          visualEffectState: "active",
        }),
      );
      return;
    }

    expect(options).toEqual(
      expect.objectContaining({
        backgroundColor: "#00000000",
        frame: false,
        transparent: true,
        hasShadow: true,
      }),
    );
  });

  it("activates and raises the latest main application window", () => {
    const win = createWindow();
    vi.mocked(win.isMinimized).mockReturnValue(true);

    focusMainWindow();

    expect(win.restore).toHaveBeenCalledOnce();
    expect(win.show).toHaveBeenCalledOnce();
    expect(win.focus).toHaveBeenCalledOnce();

    if (process.platform === "darwin") {
      expect(electronMocks.focusApp).toHaveBeenCalledOnce();
      expect(electronMocks.focusApp).toHaveBeenCalledWith({ steal: true });
      expect(win.moveTop).toHaveBeenCalledOnce();
      expect(electronMocks.focusApp.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(win.show).mock.invocationCallOrder[0],
      );
    } else {
      expect(electronMocks.focusApp).not.toHaveBeenCalled();
      expect(win.moveTop).not.toHaveBeenCalled();
    }
  });

  it("returns to the most recently focused main window", () => {
    const firstWindow = createWindow();
    const secondWindow = createWindow();
    const firstFocusHandler = (
      firstWindow.on as unknown as {
        mock: { calls: Array<[string, () => void]> };
      }
    ).mock.calls.find(([event]) => event === "focus")?.[1];

    firstFocusHandler?.();
    focusMainWindow();

    expect(firstWindow.focus).toHaveBeenCalledOnce();
    expect(secondWindow.focus).not.toHaveBeenCalled();
  });

  it("does not open DevTools when a hidden main window is revealed", () => {
    electronMocks.isPackaged = false;

    try {
      const win = createWindow(undefined, { show: false });

      focusMainWindow();

      expect(win.webContents.openDevTools).not.toHaveBeenCalled();
    } finally {
      electronMocks.isPackaged = true;
    }
  });
});

describe("openPathInNewWindow", () => {
  it("creates a new window with the resolved root and file path", async () => {
    const filePath = "/workspace/notes/daily.md";
    const createWindow = vi.fn();

    const result = await openPathInNewWindow(filePath, {
      createWindow,
      stat: vi.fn(async () => ({
        isDirectory: () => false,
        isFile: () => true,
      })) as any,
    });

    expect(result).toBe(true);
    expect(createWindow).toHaveBeenCalledWith({
      rootPath: path.dirname(filePath),
      filePath,
    });
  });
});

describe("openMarkdownFileInCurrentWindow", () => {
  it("sends a Markdown file to the existing window as a new tab", async () => {
    const currentWindow = BrowserWindowMock(
      {},
    ) as unknown as Electron.BrowserWindow;
    const focusCurrentWindow = vi.fn();
    const filePath = "/workspace/outside/daily.md";

    await expect(
      openMarkdownFileInCurrentWindow(filePath, {
        focusMainWindow: focusCurrentWindow,
        getMainWindow: () => currentWindow,
        stat: vi.fn(async () => ({
          isFile: () => true,
        })) as unknown as typeof fs.promises.stat,
      }),
    ).resolves.toBe(true);

    expect(currentWindow.webContents.send).toHaveBeenCalledWith(
      "window:open-target",
      { filePath, openInNewTab: true },
    );
    expect(focusCurrentWindow).toHaveBeenCalledOnce();
  });

  it("creates a window with the Markdown target when none exists", async () => {
    const createCurrentWindow = vi.fn(() =>
      BrowserWindowMock({}),
    ) as unknown as (target?: WindowOpenTarget) => Electron.BrowserWindow;
    const filePath = "/workspace/outside/daily.md";

    await expect(
      openMarkdownFileInCurrentWindow(filePath, {
        createWindow: createCurrentWindow,
        getMainWindow: () => null,
        stat: vi.fn(async () => ({
          isFile: () => true,
        })) as unknown as typeof fs.promises.stat,
      }),
    ).resolves.toBe(true);

    expect(createCurrentWindow).toHaveBeenCalledWith({
      filePath,
      openInNewTab: true,
    });
  });
});

describe("window close draft protection", () => {
  const writeFile = vi.spyOn(fs.promises, "writeFile");

  beforeEach(() => {
    vi.clearAllMocks();
    getCachedDirtyState.mockReturnValue(true);
    writeFile.mockResolvedValue();
  });

  afterEach(() => {
    writeFile.mockReset();
  });

  it("lets a prepared update close the window once even if the last dirty notification is stale", async () => {
    const win = createWindow();
    const close = getCloseHandler(win);
    const guard = guardUpdateWindows([win]);
    const event = { preventDefault: vi.fn() };
    try {
      await close(event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      guard.allowQuit();
      await close(event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(electronMocks.showMessageBox).not.toHaveBeenCalled();
      expect(win.destroy).not.toHaveBeenCalled();
    } finally {
      guard.release();
    }
    electronMocks.showMessageBox.mockResolvedValueOnce({ response: 2 });
    await close(event);
    expect(electronMocks.showMessageBox).toHaveBeenCalledOnce();
  });

  it("starts only one close flow for rapid repeated close events", async () => {
    const confirmation = createDeferred<{ response: number }>();
    electronMocks.showMessageBox.mockReturnValue(confirmation.promise);
    const win = createWindow();
    const close = getCloseHandler(win);
    const firstEvent = { preventDefault: vi.fn() };
    const secondEvent = { preventDefault: vi.fn() };

    const firstClose = close(firstEvent);
    const secondClose = close(secondEvent);

    confirmation.resolve({ response: 2 });
    await firstClose;
    await secondClose;

    expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(secondEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(electronMocks.showMessageBox).toHaveBeenCalledTimes(1);
  });

  it("allows closing again after the user cancels", async () => {
    electronMocks.showMessageBox.mockResolvedValue({ response: 2 });
    const win = createWindow();
    const close = getCloseHandler(win);

    await close({ preventDefault: vi.fn() });
    await close({ preventDefault: vi.fn() });

    expect(electronMocks.showMessageBox).toHaveBeenCalledTimes(2);
  });

  it("keeps close flows isolated between windows", async () => {
    const confirmation = createDeferred<{ response: number }>();
    electronMocks.showMessageBox.mockReturnValue(confirmation.promise);
    const firstWindow = createWindow();
    const secondWindow = createWindow();

    const firstClose = getCloseHandler(firstWindow)({
      preventDefault: vi.fn(),
    });
    const secondClose = getCloseHandler(secondWindow)({
      preventDefault: vi.fn(),
    });

    expect(electronMocks.showMessageBox).toHaveBeenCalledTimes(2);

    confirmation.resolve({ response: 1 });
    await firstClose;
    await secondClose;

    expect(firstWindow.destroy).toHaveBeenCalledTimes(1);
    expect(secondWindow.destroy).toHaveBeenCalledTimes(1);
  });

  it("shows the save confirmation when the renderer reports any dirty tab", async () => {
    electronMocks.showMessageBox.mockResolvedValue({ response: 2 });
    const win = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
    } as unknown as Electron.BrowserWindow;

    await checkAndCloseWindow(win);

    expect(getCachedDirtyState).toHaveBeenCalledWith(win);
    expect(electronMocks.showMessageBox).toHaveBeenCalledTimes(1);
    expect(win.destroy).not.toHaveBeenCalled();
  });

  it("saves an untitled draft by identity and closes after no dirty tabs remain", async () => {
    const executeJavaScript = vi
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          groupId: "group-1",
          tabId: "tab-draft",
          content: "draft",
          filePath: null,
          defaultFileName: "会议记录",
        }),
      )
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce("null");
    const win = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
      webContents: { executeJavaScript },
    } as unknown as Electron.BrowserWindow;
    electronMocks.showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: "C:\\notes\\draft.md",
    });

    await saveAndClose(win);

    expect(writeFile).toHaveBeenCalledWith(
      "C:\\notes\\draft.md",
      "draft",
      "utf-8",
    );
    expect(electronMocks.showSaveDialog).toHaveBeenCalledWith(
      win,
      expect.objectContaining({ defaultPath: "会议记录.md" }),
    );
    expect(executeJavaScript.mock.calls[1][0]).toContain(
      "__onCloseSaveSuccess",
    );
    expect(executeJavaScript.mock.calls[1][0]).toContain("tab-draft");
    expect(executeJavaScript.mock.calls[1][0]).toContain("draft");
    expect(win.destroy).toHaveBeenCalledTimes(1);
  });

  it("keeps the window open when the dirty snapshot getter is missing", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const executeJavaScript = createRendererExecutor({});
    const win = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
      webContents: { executeJavaScript },
    } as unknown as Electron.BrowserWindow;

    try {
      await saveAndClose(win);

      expect(executeJavaScript).toHaveBeenCalledTimes(1);
      expect(win.destroy).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        "Error during save:",
        expect.objectContaining({
          message: "Close-save snapshot bridge is unavailable",
        }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("surfaces a close-save serialization failure and keeps the window open", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const executeJavaScript = vi
      .fn()
      .mockRejectedValueOnce(new Error("serialize failed"));
    const win = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
      webContents: { executeJavaScript },
    } as unknown as Electron.BrowserWindow;

    try {
      await saveAndClose(win);

      expect(win.destroy).not.toHaveBeenCalled();
      expect(electronMocks.showMessageBox).toHaveBeenCalledWith(
        win,
        expect.objectContaining({
          type: "error",
          message: "文件保存失败",
          detail: "serialize failed",
        }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("keeps the window open when the save success callback is missing", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const snapshots = [
      {
        groupId: "group-1",
        tabId: "tab-draft",
        content: "draft",
        filePath: "C:\\notes\\draft.md",
      },
      null,
    ];
    const executeJavaScript = createRendererExecutor({
      __getNextDirtyEditor: () => snapshots.shift(),
    });
    const win = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
      webContents: { executeJavaScript },
    } as unknown as Electron.BrowserWindow;

    try {
      await saveAndClose(win);

      expect(writeFile).toHaveBeenCalledTimes(1);
      expect(executeJavaScript).toHaveBeenCalledTimes(2);
      expect(win.destroy).not.toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        "Error during save:",
        expect.objectContaining({
          message: "Close-save success bridge is unavailable",
        }),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it.each([false, 0, "", {}])(
    "keeps the window open for invalid dirty snapshot %#",
    async (invalidSnapshot) => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const executeJavaScript = vi
        .fn()
        .mockResolvedValueOnce(JSON.stringify(invalidSnapshot));
      const win = {
        isDestroyed: vi.fn(() => false),
        destroy: vi.fn(),
        webContents: { executeJavaScript },
      } as unknown as Electron.BrowserWindow;

      try {
        await saveAndClose(win);

        expect(writeFile).not.toHaveBeenCalled();
        expect(win.destroy).not.toHaveBeenCalled();
        expect(consoleError).toHaveBeenCalledWith(
          "Error during save:",
          expect.objectContaining({
            message: "Invalid close-save snapshot",
          }),
        );
      } finally {
        consoleError.mockRestore();
      }
    },
  );

  it("writes dirty snapshots in order and closes only after consuming null", async () => {
    const firstSnapshot = {
      groupId: 'group-"1',
      tabId: "tab-first",
      content: 'first "draft"\nline',
      filePath: "C:\\notes\\first.md",
    };
    const secondSnapshot = {
      groupId: "group-2",
      tabId: "tab-second",
      content: "second draft",
      filePath: "C:\\notes\\second.md",
    };
    const snapshots = [firstSnapshot, secondSnapshot, null];
    const savedSnapshots: unknown[][] = [];
    const executeJavaScript = createRendererExecutor({
      __getNextDirtyEditor: () => snapshots.shift(),
      __onCloseSaveSuccess: (...args: unknown[]) => savedSnapshots.push(args),
    });
    const win = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
      webContents: { executeJavaScript },
    } as unknown as Electron.BrowserWindow;

    await saveAndClose(win);

    expect(writeFile.mock.calls).toEqual([
      [firstSnapshot.filePath, firstSnapshot.content, "utf-8"],
      [secondSnapshot.filePath, secondSnapshot.content, "utf-8"],
    ]);
    expect(savedSnapshots).toEqual([
      [
        firstSnapshot.groupId,
        firstSnapshot.tabId,
        firstSnapshot.filePath,
        firstSnapshot.content,
      ],
      [
        secondSnapshot.groupId,
        secondSnapshot.tabId,
        secondSnapshot.filePath,
        secondSnapshot.content,
      ],
    ]);
    expect(executeJavaScript).toHaveBeenCalledTimes(5);
    expect(win.destroy).toHaveBeenCalledTimes(1);
  });

  it("keeps the window open when Save As is canceled", async () => {
    const executeJavaScript = vi.fn().mockResolvedValueOnce(
      JSON.stringify({
        groupId: "group-1",
        tabId: "tab-draft",
        content: "draft",
        filePath: null,
      }),
    );
    const win = {
      isDestroyed: vi.fn(() => false),
      destroy: vi.fn(),
      webContents: { executeJavaScript },
    } as unknown as Electron.BrowserWindow;
    electronMocks.showSaveDialog.mockResolvedValue({ canceled: true });

    await saveAndClose(win);

    expect(writeFile).not.toHaveBeenCalled();
    expect(win.destroy).not.toHaveBeenCalled();
  });
});
