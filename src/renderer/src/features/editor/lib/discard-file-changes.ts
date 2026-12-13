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
}

// 放弃某个文件的全部编辑器内更改与磁盘工作区修改。
// 用于工具栏、diff 弹窗等多入口的"放弃更改"操作。
export async function discardFileChanges(
  repositoryRoot: string,
  filePath: string,
  electron: Pick<
    ReturnType<typeof useElectron>,
    "getGitStatus" | "getFileHeadContent" | "discardWorkingTreeFiles"
  >,
  options: DiscardFileChangesOptions = {},
): Promise<DiscardFileChangesResult> {
  const relativePath = toGitRelativePath(repositoryRoot, filePath);
  const editorFilePath = toEditorFilePath(repositoryRoot, relativePath);
  const matchingTabs = useEditorStore
    .getState()
    .panelGroups.flatMap((group) =>
      group.tabs.filter(
        (tab) =>
          tab.filePath &&
          gitDocumentKey(tab.filePath) === gitDocumentKey(editorFilePath),
      ),
    );
  const hasEditorChange = matchingTabs.some((tab) => tab.isDirty);

  const statusResult = options.skipChangeCheck
    ? undefined
    : await electron.getGitStatus(repositoryRoot);
  if (
    !hasEditorChange &&
    statusResult?.code === CodeResult.Success &&
    statusResult.data &&
    !hasDiscardableFileChange(statusResult.data, relativePath)
  ) {
    if (matchingTabs.length === 0) {
      return { success: true, noChanges: true };
    }
    // 保存状态与 Git 状态都可能短暂为 clean，最终仍需以编辑器文本和 HEAD 的差异为准。
    const headResult = await electron.getFileHeadContent(
      repositoryRoot,
      relativePath,
    );
    const hasEditorContentChange =
      headResult.code === CodeResult.Success &&
      matchingTabs.some(
        (tab) => !areDiffContentsEqual(headResult.data ?? "", tab.content),
      );
    if (!hasEditorContentChange) {
      return { success: true, noChanges: true };
    }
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

function hasDiscardableFileChange(
  status: NonNullable<
    Awaited<ReturnType<ReturnType<typeof useElectron>["getGitStatus"]>>["data"]
  >,
  filePath: string,
): boolean {
  const normalizedPath = normalizeGitPath(filePath);
  const directPaths = [
    ...status.created,
    ...status.not_added,
    ...status.modified,
    ...status.deleted,
    ...status.staged,
    ...status.conflicted,
  ];

  return (
    directPaths.some(
      (candidate) => normalizeGitPath(candidate) === normalizedPath,
    ) ||
    status.files.some(
      (file) => normalizeGitPath(file.path) === normalizedPath,
    ) ||
    status.renamed.some(
      (file) =>
        normalizeGitPath(file.from) === normalizedPath ||
        normalizeGitPath(file.to) === normalizedPath,
    )
  );
}

function normalizeGitPath(path: string): string {
  return path.replace(/\\/g, "/").toLocaleLowerCase();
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
