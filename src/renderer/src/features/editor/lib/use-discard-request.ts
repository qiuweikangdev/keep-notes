import { useLayoutEffect, useRef } from "react";
import { showNoDiffChangesToast } from "@/features/diff/lib/diff-toast";
import { showAppToast } from "@/lib/app-toast";
import { checkFileDiscard } from "./discard-file-changes";

export interface DiscardTarget {
  filePath: string;
  repositoryRoot: string;
  untracked: boolean;
}

export function getDiscardDescription(
  target: { filePath: string; untracked?: boolean } | null,
) {
  const name = target?.filePath.split(/[\\/]/).pop() || "当前文件";
  const warning = target?.untracked
    ? "此文件尚未被 Git 跟踪，文件将被删除。"
    : "";
  return `确定要放弃 "${name}" 的更改吗？${warning}`;
}

export function useDiscardRequest(
  repositoryRoot: string | null,
  reader: Parameters<typeof checkFileDiscard>[2],
  activePath?: string | null,
) {
  const request = useRef(0);
  useLayoutEffect(() => {
    // 切换文档、工作区或卸载后，过期的检查不能弹出确认框。
    return () => {
      request.current++;
    };
  }, [repositoryRoot, activePath]);

  return async (filePath: string): Promise<DiscardTarget | null> => {
    if (!repositoryRoot) return null;
    const id = ++request.current;
    const state = await checkFileDiscard(repositoryRoot, filePath, reader);
    if (id !== request.current) return null;
    if (state === "unchanged") {
      showNoDiffChangesToast();
      return null;
    }
    if (state === "error") {
      showAppToast("无法检查文件更改，请稍后重试");
      return null;
    }
    // 等菜单归还焦点后再打开非模态确认框，否则它会把焦点回移当作外部点击。
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    if (id !== request.current) return null;
    return { filePath, repositoryRoot, untracked: state === "untracked" };
  };
}
