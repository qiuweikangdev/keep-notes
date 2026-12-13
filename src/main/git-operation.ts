import { promises as fs } from "node:fs";
import path from "node:path";
import { CodeResult, type GitOperationResponse } from "../shared/types";

const running = new Set<string>();

async function getRepositoryKey(dir: string) {
  // 同仓库的子目录及符号链接共用写锁。向上查找最近的 .git，避免为推送再启动 Git。
  const absolute = await fs.realpath(dir).catch(() => path.resolve(dir));
  let parent = absolute;
  while (true) {
    const marker = path.join(parent, ".git");
    try {
      return await fs.realpath(marker);
    } catch {
      const next = path.dirname(parent);
      if (next === parent) return absolute;
      parent = next;
    }
  }
}

export async function runGitWrite<T>(
  dir: string,
  operation: () => Promise<T>,
): Promise<T | GitOperationResponse> {
  const key = await getRepositoryKey(dir);
  // 不能排队重放用户的操作，等待期间 HEAD 或暂存区可能已改变。
  if (running.has(key))
    return {
      code: CodeResult.Fail,
      errorKind: "busy",
      message: "该仓库正在执行其他 Git 操作，请稍后重试。",
    };
  running.add(key);
  try {
    return await operation();
  } finally {
    running.delete(key);
  }
}
