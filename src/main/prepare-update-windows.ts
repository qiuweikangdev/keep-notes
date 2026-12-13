import { getMainWindowsForUpdate } from "./window";
import {
  getQuickEditorWindowsForUpdate,
  prepareQuickEditorsForUpdate,
} from "./quick-editor-window";
import { guardUpdateWindows } from "./update-window-guard";

const changedMessage = "编辑窗口正在变化，请稍后重新安装。";

// 各主窗口独立持有文档和写盘队列。先处理浮窗，让同源草稿的另存为结果同步回所属窗口。
export async function prepareUpdateWindows(): Promise<() => void> {
  const main = getMainWindowsForUpdate();
  const quick = getQuickEditorWindowsForUpdate();
  const windows = new Set([...main, ...quick]);
  const guard = guardUpdateWindows([...windows]);
  try {
    const checkQuickEditors = await prepareQuickEditorsForUpdate(quick);
    for (const win of main) {
      if (win.isDestroyed() || win.webContents.isLoadingMainFrame())
        throw new Error(changedMessage);
      const problem: unknown = await win.webContents.executeJavaScript(
        "window.__prepareEditorUpdate?.()",
      );
      if (problem !== null)
        throw new Error(
          typeof problem === "string" && problem ? problem : changedMessage,
        );
    }

    guard.lockInput();
    const ready = await Promise.all(
      main.map((win) =>
        win.webContents.executeJavaScript("window.__isEditorUpdateReady?.()"),
      ),
    );
    if (ready.some((value) => value !== true) || !(await checkQuickEditors()))
      throw new Error(changedMessage);
    // 对话框期间可能新开窗口，不能沿用之前检查的名单退出。
    const current = [
      ...getMainWindowsForUpdate(),
      ...getQuickEditorWindowsForUpdate(),
    ];
    if (
      current.length !== windows.size ||
      current.some((win) => !windows.has(win))
    )
      throw new Error(changedMessage);
    guard.allowQuit();
    return guard.release;
  } catch (error) {
    guard.release();
    throw error;
  }
}
