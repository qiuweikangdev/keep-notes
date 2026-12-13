import type { BrowserWindow } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getMainWindowsForUpdate } from "./window";
import {
  getQuickEditorWindowsForUpdate,
  prepareQuickEditorsForUpdate,
} from "./quick-editor-window";
import { prepareUpdateWindows } from "./prepare-update-windows";
import { handleUpdateWindowClose } from "./update-window-guard";

vi.mock("./window", () => ({ getMainWindowsForUpdate: vi.fn() }));
vi.mock("./quick-editor-window", () => ({
  getQuickEditorWindowsForUpdate: vi.fn(),
  prepareQuickEditorsForUpdate: vi.fn(),
}));

function editorWindow() {
  return {
    webContents: {
      isLoadingMainFrame: () => false,
      executeJavaScript: vi.fn(async (script: string) =>
        script.includes("isEditorUpdateReady") ? true : null,
      ),
    },
    isDestroyed: () => false,
    isEnabled: () => true,
    setEnabled: vi.fn(),
  } as unknown as BrowserWindow;
}

describe("update window preparation", () => {
  const main = editorWindow(),
    quick = editorWindow();
  const checkQuick = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    checkQuick.mockResolvedValue(true);
    vi.mocked(getMainWindowsForUpdate).mockReturnValue([main]);
    vi.mocked(getQuickEditorWindowsForUpdate).mockReturnValue([quick]);
    vi.mocked(prepareQuickEditorsForUpdate).mockResolvedValue(checkQuick);
  });
  it("holds close requests until all editors finish and only bypasses protection for the checked windows", async () => {
    const event = { preventDefault: vi.fn() };
    const preparing = prepareUpdateWindows();
    expect(handleUpdateWindowClose(main, event)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    const release = await preparing;
    try {
      expect(prepareQuickEditorsForUpdate).toHaveBeenCalledBefore(
        vi.mocked(main.webContents.executeJavaScript),
      );
      expect(main.webContents.executeJavaScript).toHaveBeenCalledTimes(2);
      expect(checkQuick).toHaveBeenCalledOnce();
      expect(handleUpdateWindowClose(quick, event)).toBe(true);
      expect(handleUpdateWindowClose(main, event)).toBe(true);
      expect(handleUpdateWindowClose(editorWindow(), event)).toBe(false);
      expect(event.preventDefault).toHaveBeenCalledOnce();
    } finally {
      release();
    }
    expect(handleUpdateWindowClose(main, event)).toBe(false);
    expect(quick.setEnabled).toHaveBeenLastCalledWith(true);
  });
  it("cancels the whole installation if a second window cancels Save As or has no bridge", async () => {
    const other = editorWindow();
    vi.mocked(getMainWindowsForUpdate).mockReturnValue([main, other]);
    vi.mocked(other.webContents.executeJavaScript)
      .mockResolvedValueOnce("取消保存")
      .mockResolvedValueOnce(undefined);
    await expect(prepareUpdateWindows()).rejects.toThrow("取消保存");
    await expect(prepareUpdateWindows()).rejects.toThrow("编辑窗口");
    expect(handleUpdateWindowClose(main, { preventDefault: vi.fn() })).toBe(
      false,
    );
    expect(main.setEnabled).not.toHaveBeenCalled();
  });
  it("restores input if an editor stops answering after windows were locked", async () => {
    vi.useFakeTimers();
    try {
      checkQuick.mockReturnValueOnce(new Promise(() => {}));
      let failure: unknown;
      const attempt = prepareUpdateWindows().catch((error) => {
        failure = error;
      });
      await vi.advanceTimersByTimeAsync(15000);
      expect(main.setEnabled).toHaveBeenCalledWith(false);
      expect(main.setEnabled).toHaveBeenLastCalledWith(true);
      expect(failure).toEqual(
        expect.objectContaining({ message: expect.stringContaining("超时") }),
      );
      expect(handleUpdateWindowClose(quick, { preventDefault: vi.fn() })).toBe(
        false,
      );
      await attempt;
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores input if an edit or a new window appeared during the save dialogs", async () => {
    checkQuick.mockResolvedValueOnce(false);
    await expect(prepareUpdateWindows()).rejects.toThrow();
    expect(quick.setEnabled).toHaveBeenLastCalledWith(true);
    vi.mocked(getMainWindowsForUpdate)
      .mockReturnValueOnce([main])
      .mockReturnValueOnce([main, editorWindow()]);
    await expect(prepareUpdateWindows()).rejects.toThrow();
    expect(main.setEnabled).toHaveBeenLastCalledWith(true);
    expect(handleUpdateWindowClose(quick, { preventDefault: vi.fn() })).toBe(
      false,
    );
  });
});
