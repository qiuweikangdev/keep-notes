import { useEditorStore } from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";
import {
  backgroundEditorSaveCoordinator,
  editorSaveCoordinator,
  flushEditorChange,
  richDocumentSessionManager,
} from "./editor-runtime";

export function gitDocumentKey(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  return /^(?:[a-z]:|\/\/)/i.test(normalized)
    ? normalized.toLowerCase()
    : normalized;
}

// 暂存只等待所选路径，切换分支和拉取则要覆盖仓库中已离开前台的文档。
export async function flushGitWorkingTree(
  root: string,
  files?: string[],
): Promise<boolean> {
  const prefix = gitDocumentKey(root).replace(/\/+$/, "") + "/";
  const targets =
    files && new Set(files.map((file) => gitDocumentKey(prefix + file)));
  const matches = (path: string) => {
    const key = gitDocumentKey(path);
    return targets ? targets.has(key) : key.startsWith(prefix);
  };
  const isCurrent = () => useTreeStore.getState().treeRoot?.key === root;
  if (!isCurrent()) return false;
  try {
    // 同一文档在多个分栏里可能既有源码合并又有富文本序列化，先结清两种编辑。
    const edits = useEditorStore
      .getState()
      .panelGroups.flatMap((group) =>
        group.tabs.flatMap((tab) =>
          tab.filePath && matches(tab.filePath)
            ? [flushEditorChange(group.id, tab.id)]
            : [],
        ),
      );
    await Promise.all(edits);
    for (const queue of [
      backgroundEditorSaveCoordinator,
      editorSaveCoordinator,
    ]) {
      const saved = await Promise.all(
        queue
          .getPendingPaths()
          .filter(matches)
          .map((path) => queue.flush(path)),
      );
      if (saved.includes(false)) return false;
    }
    // 等待期间若有新输入、保存失败或切换仓库，不能继续使用旧快照。
    return (
      isCurrent() &&
      !editorSaveCoordinator.getPendingPaths().some(matches) &&
      !backgroundEditorSaveCoordinator.getPendingPaths().some(matches) &&
      !useEditorStore
        .getState()
        .panelGroups.some((group) =>
          group.tabs.some(
            (tab) =>
              tab.filePath &&
              matches(tab.filePath) &&
              (tab.isDirty ||
                richDocumentSessionManager
                  .getRuntime(tab.filePath)
                  ?.hasPendingDocumentChange?.()),
          ),
        )
    );
  } catch {
    return false;
  }
}
