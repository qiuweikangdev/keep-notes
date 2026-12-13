import type { BrowserWindow } from "electron";

let preparing: Set<BrowserWindow> | null = null;
let quitting = false;

// 只有本次检查过的窗口允许直接关闭。准备期间拦住重复的关闭请求，失败后恢复常规保护。
export function handleUpdateWindowClose(
  win: BrowserWindow,
  event: { preventDefault(): void },
): boolean {
  if (!preparing?.has(win)) return false;
  if (!quitting) event.preventDefault();
  return true;
}

export function guardUpdateWindows(windows: BrowserWindow[]) {
  if (preparing) throw new Error("正在准备安装更新。");
  const guarded = new Set(windows);
  preparing = guarded;
  const disabled: BrowserWindow[] = [];
  return {
    lockInput() {
      // 另存为已全部结束，此时冻结输入并检查最后一次编辑。
      for (const win of guarded) {
        if (win.isDestroyed() || !win.isEnabled())
          throw new Error("编辑窗口正在变化，请稍后重新安装。");
        win.setEnabled(false);
        disabled.push(win);
      }
    },
    allowQuit() {
      quitting = true;
    },
    release() {
      if (preparing !== guarded) return;
      preparing = null;
      quitting = false;
      for (const win of disabled) if (!win.isDestroyed()) win.setEnabled(true);
    },
  };
}
