export function isGitDialogOpen(): boolean {
  // Git 面板和子弹窗经 Portal 挂在 body，原生菜单事件没有可追溯的键盘目标。
  return document.querySelector("[data-git-dialog]") !== null;
}
