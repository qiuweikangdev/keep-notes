const inFlight = new Map<string, ReturnType<Window["gitAPI"]["detect"]>>();

export async function detectGitRepo(root: string) {
  // 标题栏、编辑器和 Git 面板可能同时检测同一路径，只共享尚未完成的 IPC。
  const existing = inFlight.get(root);
  if (existing) return existing;
  const request = window.gitAPI.detect(root);
  inFlight.set(root, request);
  try {
    return await request;
  } finally {
    // 目录可能刚初始化为仓库，失败或成功后下一次操作都要重新检测。
    inFlight.delete(root);
  }
}
