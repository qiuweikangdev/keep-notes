import { CodeResult } from "@shared/types";
import { isEditorSerializationError } from "./editor-serialization-error";
import { useEditorStore } from "@/store/editor.store";
import {
  getEditorDocumentPath,
  matchesEditorDocumentPath,
} from "./editor-document-path";
import {
  backgroundEditorSaveCoordinator,
  editorSaveCoordinator,
  flushEditorChange,
  richDocumentSessionManager,
} from "./editor-runtime";

const changedMessage = "文档正在变化，请稍后重新安装。";

function getTabs() {
  return useEditorStore
    .getState()
    .panelGroups.flatMap((group) =>
      group.tabs.map((tab) => ({ groupId: group.id, tab })),
    );
}

function hasPendingRichChange(path: string) {
  return richDocumentSessionManager
    .getRuntime(path)
    ?.hasPendingDocumentChange?.();
}

// 另存为可能持续一段时间，所有窗口完成后还要复核一次，不能只依赖主进程缓存。
export function isEditorUpdateReady(): boolean {
  if (
    backgroundEditorSaveCoordinator.hasPending() ||
    editorSaveCoordinator.getPendingPaths().length
  )
    return false;
  return getTabs().every(
    ({ tab }) =>
      !tab.pendingFilePath &&
      !hasPendingRichChange(getEditorDocumentPath(tab)) &&
      tab.saveStatus !== "error" &&
      (tab.filePath ? !tab.isDirty : !tab.content.trim()),
  );
}

async function flushEditorFiles() {
  const tabs = getTabs();
  if (tabs.some(({ tab }) => tab.pendingFilePath)) return changedMessage;

  // 先合并源码分栏的输入，再同步未激活标签仍持有的富文本会话。
  await Promise.all(
    tabs.map(({ groupId, tab }) => flushEditorChange(groupId, tab.id)),
  );
  for (const path of new Set(
    getTabs().map(({ tab }) => getEditorDocumentPath(tab)),
  )) {
    if (hasPendingRichChange(path))
      await richDocumentSessionManager.serializePendingChange(path);
    if (hasPendingRichChange(path)) return changedMessage;
  }
  for (const queue of [
    backgroundEditorSaveCoordinator,
    editorSaveCoordinator,
  ]) {
    for (const path of queue.getPendingPaths()) {
      if (!(await queue.flush(path)))
        return `“${path.split(/[\\/]/).pop()}”保存失败，请检查文件后重试。`;
    }
  }
  return null;
}

// 旧写入成功时若正好发生撤销，队列可能已清空而标签仍标记为待保存。
// 仅在同一文档的所有分栏与磁盘完全一致时确认保存，避免回写覆盖外部修改。
async function verifyFile(path: string) {
  const disk = await window.electronAPI.readFile(path);
  if (
    editorSaveCoordinator.hasPending(path) ||
    backgroundEditorSaveCoordinator.hasPending(path) ||
    hasPendingRichChange(path)
  )
    return changedMessage;
  const matching = getTabs().filter(({ tab }) =>
    matchesEditorDocumentPath(tab, path),
  );
  if (
    !matching.length ||
    matching.some(({ tab }) => tab.pendingFilePath || tab.content !== disk)
  ) {
    return `“${path.split(/[\\/]/).pop()}”与磁盘内容不一致，请确认后重试。`;
  }
  useEditorStore.getState().setFileSaveState(path, "clean", null);
  return null;
}

async function saveDraft(path: string) {
  const target = getTabs().find(({ tab }) =>
    matchesEditorDocumentPath(tab, path),
  );
  if (!target || target.tab.filePath || !target.tab.content.trim()) return null;
  const { groupId, tab } = target;
  if (tab.pendingFilePath || hasPendingRichChange(path)) return changedMessage;
  const result = await window.electronAPI.saveAs(
    tab.content,
    tab.temporaryTitle ?? undefined,
  );
  if (result.code !== CodeResult.Success || !result.data)
    return result.message || "已取消安装，草稿和更新包已保留。";

  // 保存对话框打开期间，关联浮窗和分栏仍可能修改草稿。只绑定刚才写入的版本。
  const current = getTabs().filter((item) =>
    matchesEditorDocumentPath(item.tab, path),
  );
  if (
    !current.some(
      (item) => item.groupId === groupId && item.tab.id === tab.id,
    ) ||
    current.some(
      (item) => item.tab.content !== tab.content || item.tab.pendingFilePath,
    ) ||
    hasPendingRichChange(path)
  )
    return changedMessage;
  const state = useEditorStore.getState();
  state.setTabFilePath(groupId, tab.id, result.data.filePath);
  return null;
}

export async function prepareEditorUpdate(): Promise<string | null> {
  try {
    const problem = await flushEditorFiles();
    if (problem) return problem;
    const files = new Set<string>();
    const drafts = new Set<string>();
    for (const { tab } of getTabs()) {
      if (
        tab.pendingFilePath ||
        hasPendingRichChange(getEditorDocumentPath(tab))
      )
        return changedMessage;
      if (
        tab.saveStatus === "error" &&
        isEditorSerializationError(tab.errorMessage)
      )
        return "富文本转换失败，请检查文档后重试。";
      if (tab.filePath) {
        if (tab.isDirty || tab.saveStatus === "error") files.add(tab.filePath);
      } else if (tab.content.trim()) drafts.add(getEditorDocumentPath(tab));
    }
    for (const path of files) {
      const error = await verifyFile(path);
      if (error) return error;
    }
    for (const path of drafts) {
      const error = await saveDraft(path);
      if (error) return error;
    }
    return isEditorUpdateReady() ? null : changedMessage;
  } catch {
    return "无法确认所有文档已保存，请检查文件后重试。";
  }
}
