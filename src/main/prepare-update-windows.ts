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
  let verificationTimeout: ReturnType<typeof setTimeout> | undefined;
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
    // 只限制锁定输入后的只读复核。另存为可以持续等待用户选择，复核超时则恢复所有窗口。
    const checks: Promise<unknown>[] = main.map((win) =>
      win.webContents.executeJavaScript("window.__isEditorUpdateReady?.()"),
    );
    const ready = await Promise.race([
      Promise.all([...checks, checkQuickEditors()]),
      new Promise<never>((_, reject) => {
        verificationTimeout = setTimeout(
          () => reject(new Error("检查文档保存状态超时，请重试安装。")),
          15_000,
        );
      }),
    ]);
    if (ready.some((value) => value !== true)) throw new Error(changedMessage);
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
  } finally {
    clearTimeout(verificationTimeout);
  }
}
