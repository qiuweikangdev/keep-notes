import type { useElectron } from "@/hooks/use-electron";
import { useEditorStore } from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";
import {
  CodeResult,
  type ApiResponse,
  type GitDiscardResult,
} from "@shared/types";
import { areDiffContentsEqual } from "@/features/diff/lib/diff-content";
import { notifyGitStatusChange } from "@/features/git/lib/git-status-change";
import {
  editorCache,
  editorSaveCoordinator,
  backgroundEditorSaveCoordinator,
  flushEditorChange,
  richDocumentSessionManager,
} from "./editor-runtime";
import { gitDocumentKey, toGitRelativePath } from "./editor-git-actions";
import { isImageFile } from "@shared/image-file";

interface DiscardFileChangesResult {
  success: boolean;
  noChanges?: boolean;
}

interface DiscardFileChangesOptions {
  skipChangeCheck?: boolean;
  confirmedUntracked?: boolean;
}

type DiscardReader = Pick<
  ReturnType<typeof useElectron>,
  "getGitStatus" | "getFileHeadContent"
>;
type DiscardState = "changed" | "untracked" | "unchanged" | "error";

// 只检查工作区和编辑缓冲区，不能为了显示提示就暂停保存、写盘或恢复文件。
export async function checkFileDiscard(
  repositoryRoot: string,
  filePath: string,
  electron: DiscardReader,
): Promise<DiscardState> {
  const relativePath = toGitRelativePath(repositoryRoot, filePath);
  const path = toEditorFilePath(repositoryRoot, relativePath);
  const key = gitDocumentKey(path);
  const matches = (file: string) =>
    gitDocumentKey(toEditorFilePath(repositoryRoot, file)) === key;
  const getTabs = () =>
    useEditorStore
      .getState()
      .panelGroups.flatMap((group) =>
        group.tabs.flatMap((tab) =>
          tab.filePath && gitDocumentKey(tab.filePath) === key
            ? [{ groupId: group.id, tab }]
            : [],
        ),
      );
  try {
    const tabs = getTabs();
    if (
      tabs.some(({ tab }) => tab.pendingFilePath || tab.loadStatus !== "ready")
    )
      return "error";
    // 先让分栏、富文本和源码输入同步到内存。isDirty 为真时也可能已经撤销到原文。
    await Promise.all(
      tabs.map(({ groupId, tab }) => flushEditorChange(groupId, tab.id)),
    );
    if (
      richDocumentSessionManager.getRuntime(path)?.hasPendingDocumentChange?.()
    ) {
      await richDocumentSessionManager.serializePendingChange(path);
    }
    const result = await electron.getGitStatus(repositoryRoot);
    if (result.code !== CodeResult.Success || !result.data) return "error";
    const status = result.data;
    const entry = status.files.find((file) => matches(file.path));
    if (entry?.working_dir === "?" || status.not_added.some(matches))
      return "untracked";
    // Git 短状态第二列才代表可放弃的更改。只有暂存区变化时，不能拿 HEAD 作比较。
    if (
      entry
        ? entry.working_dir.trim() && entry.working_dir !== "!"
        : !status.staged.some(matches) &&
          (status.modified.some(matches) || status.deleted.some(matches))
    )
      return "changed";
    if (!tabs.length || isImageFile(path)) return "unchanged";

    const index = await electron.getFileHeadContent(
      repositoryRoot,
      relativePath,
      "INDEX",
    );
    if (index.code !== CodeResult.Success || typeof index.data !== "string")
      return "error";
    const baseline = index.data;
    const differs = (content: string) =>
      !areDiffContentsEqual(baseline, content);
    if (getTabs().some(({ tab }) => differs(tab.content))) return "changed";
    for (const pending of editorSaveCoordinator.getPendingPaths()) {
      if (gitDocumentKey(pending) !== key) continue;
      const content = editorSaveCoordinator.getPendingContent(pending);
      if (content !== null && differs(content)) return "changed";
    }
    return richDocumentSessionManager
      .getRuntime(path)
      ?.hasPendingDocumentChange?.() ||
      backgroundEditorSaveCoordinator.hasPending(path)
      ? "changed"
      : "unchanged";
  } catch {
    return "error";
  }
}

// 用户确认期间内容可能已被其他窗口恢复，执行前再检查一次。
export async function discardFileChanges(
  repositoryRoot: string,
  filePath: string,
  electron: DiscardReader &
    Pick<ReturnType<typeof useElectron>, "discardWorkingTreeFiles">,
  options: DiscardFileChangesOptions = {},
): Promise<DiscardFileChangesResult> {
  const relativePath = toGitRelativePath(repositoryRoot, filePath);
  if (!options.skipChangeCheck) {
    const state = await checkFileDiscard(repositoryRoot, filePath, electron);
    if (state === "unchanged") return { success: true, noChanges: true };
    // 文件在确认期间变成未跟踪时，旧的恢复确认不能授权删除。
    if (
      state === "error" ||
      (state === "untracked" && !options.confirmedUntracked)
    )
      return { success: false };
  }
  const result = await electron.discardWorkingTreeFiles(repositoryRoot, [
    relativePath,
  ]);
  if (result.code !== CodeResult.Success) return { success: false };
  notifyGitStatusChange(repositoryRoot);
  return { success: true };
}

// 面板、工具栏与差异窗口共享同一套保存保护。文件只按明确的 Git 删除结果关闭，读取失败保留原标签。
export async function discardEditorFiles(
  root: string,
  files: string[],
): Promise<ApiResponse<GitDiscardResult>> {
  const isCurrent = () => useTreeStore.getState().treeRoot?.key === root;
  const abort = {
    code: CodeResult.Fail,
    message: "文档或工作区正在变化，已取消放弃更改",
  };
  if (!isCurrent()) return abort;

  const paths = new Map<string, Set<string>>();
  for (const file of files) {
    const path = toEditorFilePath(root, file);
    paths.set(gitDocumentKey(path), new Set([path]));
  }
  const edits: Array<() => Promise<void>> = [];
  for (const group of useEditorStore.getState().panelGroups) {
    for (const tab of group.tabs) {
      if (!tab.filePath) continue;
      const aliases = paths.get(gitDocumentKey(tab.filePath));
      if (!aliases) continue;
      if (tab.pendingFilePath) return abort;
      aliases.add(tab.filePath);
      edits.push(() => flushEditorChange(group.id, tab.id));
    }
  }
  try {
    // 先等待富文本和分栏合并落入保存队列，不能只取消尚未启动的定时器。
    await Promise.all(edits.map((flush) => flush()));
    for (const path of backgroundEditorSaveCoordinator.getPendingPaths()) {
      if (
        paths.has(gitDocumentKey(path)) &&
        !(await backgroundEditorSaveCoordinator.flush(path))
      )
        return abort;
    }
  } catch {
    return abort;
  }
  for (const path of editorSaveCoordinator.getPendingPaths()) {
    paths.get(gitDocumentKey(path))?.add(path);
  }
  const allPaths = [...paths.values()].flatMap((aliases) => [...aliases]);
  const paused = await editorSaveCoordinator.pauseForDiscard(allPaths);
  if (!paused) return abort;
  const discarded = new Set<string>();
  const hasNewerEdit = (path: string) =>
    paused.hasNewerEdit(path) ||
    richDocumentSessionManager.getRuntime(path)?.hasPendingDocumentChange?.();
  try {
    if (!isCurrent() || allPaths.some(hasNewerEdit)) return abort;
    const result = await window.gitAPI.discardWorkingTreeFiles(root, files);
    if (!result.data) return result;
    const { restored, deleted } = result.data;
    const deletedKeys = new Set(
      deleted.map((file) => gitDocumentKey(toEditorFilePath(root, file))),
    );
    // 磁盘与暂存区一致时不执行 checkout。只允许单文件入口将已打开的草稿恢复为磁盘内容。
    const editorOnly =
      files.length === 1 && result.data.unchanged?.includes(files[0]);
    const openKeys = new Set(
      useEditorStore
        .getState()
        .panelGroups.flatMap((group) =>
          group.tabs.flatMap((tab) =>
            tab.filePath ? [gitDocumentKey(tab.filePath)] : [],
          ),
        ),
    );
    let failedReads = 0;
    for (const file of editorOnly ? files : [...restored, ...deleted]) {
      const path = toEditorFilePath(root, file);
      const key = gitDocumentKey(path);
      const aliases = paths.get(key);
      if (!aliases) continue;
      if (!editorOnly) {
        for (const alias of aliases) {
          discarded.add(alias);
          editorCache.delete(alias);
        }
      }
      if (!isCurrent() || isImageFile(path) || !openKeys.has(key)) continue;
      let content: string | null = null;
      if (!deletedKeys.has(key)) {
        try {
          content = await window.electronAPI.readFile(path);
        } catch {
          failedReads++;
          continue;
        }
      }
      if (!isCurrent() || [...aliases].some(hasNewerEdit)) continue;
      const matching = useEditorStore
        .getState()
        .panelGroups.flatMap((group) =>
          group.tabs
            .filter(
              (tab) =>
                tab.filePath &&
                !tab.pendingFilePath &&
                gitDocumentKey(tab.filePath) === key,
            )
            .map((tab) => ({ groupId: group.id, tab })),
        );
      if (editorOnly) {
        if (!matching.some(({ tab }) => tab.isDirty || tab.content !== content))
          continue;
        for (const alias of aliases) discarded.add(alias);
      }
      const latest = useEditorStore.getState();
      richDocumentSessionManager.discardPendingChange(path);
      for (const { groupId, tab } of matching) {
        if (!tab.filePath) continue;
        if (content === null) latest.resetTab(groupId, tab.id);
        else {
          editorCache.setContent(tab.filePath, content);
          latest.completeTabLoad(groupId, tab.id, tab.filePath, content);
        }
      }
      if (content !== null)
        useTreeStore.getState().updateNodeContent(path, content);
      if (editorOnly)
        return { code: CodeResult.Success, message: "已放弃未保存的编辑" };
    }
    return failedReads
      ? {
          ...result,
          code: CodeResult.Fail,
          message: `${result.message ?? "操作已完成"}，另有 ${failedReads} 个文件未能重新读取，已保留标签内容`,
        }
      : result;
  } catch {
    return { code: CodeResult.Fail, message: "放弃更改失败" };
  } finally {
    paused.release(discarded);
  }
}

// diff 入口可能传入 Git 相对路径，编辑器、缓存和保存队列统一使用绝对路径。
function toEditorFilePath(
  repositoryRoot: string,
  relativePath: string,
): string {
  const separator = repositoryRoot.includes("\\") ? "\\" : "/";
  const normalizedRoot = repositoryRoot.replace(/[/\\]+$/, "");
  const normalizedRelative = relativePath
    .replace(/[/\\]/g, separator)
    .replace(/^[/\\]+/, "");
  return `${normalizedRoot}${separator}${normalizedRelative}`;
}
