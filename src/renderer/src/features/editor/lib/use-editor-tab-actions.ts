import { useCallback, useEffect, useState } from "react";

import { useElectron } from "@/hooks/use-electron";
import { useDiffStore } from "@/store/diff.store";
import {
  useEditorStore,
  type EditorMode,
  type EditorTab,
} from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";
import { CodeResult } from "@/types";
import { getRevealInFileManagerLabel } from "@/features/file-tree/utils";
import {
  showNoDiffChangesToast,
  showNoDiffContentToast,
} from "@/features/diff/lib/diff-toast";
import { areDiffContentsEqual } from "@/features/diff/lib/diff-content";
import { hasNoHeadVersion, toGitRelativePath } from "./editor-git-actions";
import { requestEditorBodyFocus } from "./editor-body-focus";
import { getEditorDocumentPath } from "./editor-document-path";
import {
  editorCache,
  flushEditorChange,
  richDocumentSessionManager,
} from "./editor-runtime";
import { showAppToast } from "@/lib/app-toast";
import { useDiscardRequest, type DiscardTarget } from "./use-discard-request";
import { discardFileChanges } from "./discard-file-changes";
import { selectEditorToolbarSignature } from "./editor-view-selectors";

interface UseEditorTabActionsOptions {
  groupId: string;
  tabId?: string | null;
  onNewTab: () => void;
  onSplitRight: () => void;
  onSplitDown: () => void;
}

export function useEditorTabActions({
  groupId,
  tabId,
  onNewTab,
  onSplitRight,
  onSplitDown,
}: UseEditorTabActionsOptions) {
  useEditorStore(selectEditorToolbarSignature(groupId));
  const group = useEditorStore
    .getState()
    .panelGroups.find((item) => item.id === groupId);
  const targetTabId = tabId ?? group?.activeTabId;
  const tab = group?.tabs.find((item) => item.id === targetTabId);
  const getTargetTab = useCallback(() => {
    const state = useEditorStore.getState();
    const targetGroup = state.panelGroups.find((item) => item.id === groupId);
    const currentTabId = tabId ?? targetGroup?.activeTabId;
    return targetGroup?.tabs.find((item) => item.id === currentTabId);
  }, [groupId, tabId]);
  const repositoryRoot = useTreeStore((state) => state.treeRoot?.key ?? null);
  const setTabMode = useEditorStore((state) => state.setTabMode);
  const setTabParseError = useEditorStore((state) => state.setTabParseError);
  const openDiff = useDiffStore((state) => state.openDiff);
  const closeDiff = useDiffStore((state) => state.closeDiff);
  const updateContent = useDiffStore((state) => state.updateContent);
  const {
    detectGitRepo,
    discardWorkingTreeFiles,
    getFileHeadContent,
    getGitStatus,
    openInExplorer,
  } = useElectron();
  const [isGitRepo, setIsGitRepo] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<DiscardTarget | null>(
    null,
  );
  const checkDiscard = useDiscardRequest(repositoryRoot, {
    getGitStatus,
    getFileHeadContent,
  });
  useEffect(() => setDiscardTarget(null), [repositoryRoot]);
  const revealInFileManagerLabel = getRevealInFileManagerLabel(
    window.electronAPI?.getPlatform?.(),
  );

  useEffect(() => {
    let active = true;
    if (!repositoryRoot) {
      setIsGitRepo(false);
      return;
    }

    void detectGitRepo(repositoryRoot).then((result) => {
      if (active) {
        setIsGitRepo(
          result.code === CodeResult.Success &&
            result.data?.isGitRepo === true &&
            !result.data.isSubdirectory,
        );
      }
    });
    return () => {
      active = false;
    };
  }, [detectGitRepo, repositoryRoot]);

  const flushEditorSnapshot = useCallback(
    async (
      targetTab: EditorTab,
      reconcileSource = false,
    ): Promise<EditorTab | null> => {
      // 读取期间标题已指向新文件，不能拿旧快照切换模式或打开浮窗。
      if (targetTab.loadStatus === "loading") return null;
      const documentPath = getEditorDocumentPath(targetTab);
      if (
        targetTab.mode === "rich" &&
        richDocumentSessionManager.getRuntime(documentPath)
      ) {
        await richDocumentSessionManager.serializePendingChange(documentPath, {
          reconcileSource,
        });
      } else {
        // 分屏中的源码输入可能仍在合并，切换模式前需保留原标签和模式直到合并完成。
        await flushEditorChange(groupId, targetTab.id, { reconcileSource });
        if (
          richDocumentSessionManager
            .getRuntime(documentPath)
            ?.hasPendingDocumentChange?.()
        ) {
          await richDocumentSessionManager.serializePendingChange(documentPath);
        }
      }

      const latestTab = getTargetTab();
      if (
        latestTab?.id !== targetTab.id ||
        latestTab.mode !== targetTab.mode ||
        latestTab.pendingFilePath ||
        getEditorDocumentPath(latestTab) !== documentPath
      )
        return null;
      return latestTab;
    },
    [getTargetTab, groupId],
  );

  const handleModeChange = useCallback(
    async (mode: EditorMode) => {
      let currentTab: EditorTab | null | undefined = getTargetTab();
      if (!currentTab || currentTab.mode === mode) return;

      const origin = document.activeElement;
      currentTab = await flushEditorSnapshot(currentTab, mode === "source");
      if (!currentTab) return;
      if (mode === "rich") {
        // 解析错误的显式重试绕过块缓存，普通文件打开仍可复用相同源码。
        if (currentTab.parseErrorMessage)
          editorCache.invalidateBlocks(getEditorDocumentPath(currentTab));
        setTabParseError(groupId, currentTab.id, null);
      }
      const canReuseRichDocument =
        mode === "rich" &&
        currentTab.filePath !== null &&
        editorCache.hasParsedSource(currentTab.filePath, currentTab.content);
      setTabMode(groupId, currentTab.id, mode, {
        reloadRichDocument: !canReuseRichDocument,
      });
      requestEditorBodyFocus(groupId, currentTab.id, origin);
    },
    [flushEditorSnapshot, getTargetTab, groupId, setTabMode, setTabParseError],
  );

  const handleDiff = useCallback(async () => {
    let currentTab: EditorTab | null | undefined = getTargetTab();
    if (!currentTab?.filePath || !repositoryRoot) return;
    currentTab = await flushEditorSnapshot(currentTab);
    if (!currentTab?.filePath) return;
    const filePath = currentTab.filePath;
    const editorContent = currentTab.content;

    const relativePath = toGitRelativePath(repositoryRoot, filePath);
    const result = await getFileHeadContent(repositoryRoot, relativePath);
    let headContent = result.data ?? "";

    if (result.code !== CodeResult.Success) {
      const statusResult = await getGitStatus(repositoryRoot);
      if (
        statusResult.code !== CodeResult.Success ||
        !statusResult.data ||
        !hasNoHeadVersion(statusResult.data, relativePath)
      ) {
        closeDiff();
        return;
      }
      // 未跟踪或首次新增的文件在 HEAD 中没有内容，以空文件作为差异基线。
      headContent = "";
    }

    if (areDiffContentsEqual(headContent, editorContent)) {
      showNoDiffContentToast();
      return;
    }

    openDiff(filePath, headContent, editorContent);
    updateContent(headContent, editorContent);
  }, [
    closeDiff,
    flushEditorSnapshot,
    getFileHeadContent,
    getGitStatus,
    getTargetTab,
    openDiff,
    repositoryRoot,
    updateContent,
  ]);

  const handleRevealInFileManager = useCallback(() => {
    const currentTab = getTargetTab();
    if (!currentTab?.filePath || currentTab.pendingFilePath) return;
    void openInExplorer(currentTab.filePath);
  }, [getTargetTab, openInExplorer]);

  const handleModeToggle = useCallback(() => {
    const currentTab = getTargetTab();
    if (!currentTab) return;
    void handleModeChange(currentTab.mode === "rich" ? "source" : "rich");
  }, [getTargetTab, handleModeChange]);

  const handleOpenFloatingWindow = useCallback(async () => {
    let currentTab: EditorTab | null | undefined = getTargetTab();
    if (!currentTab) {
      window.electronAPI.createQuickEditorWindow();
      return;
    }

    const origin = document.activeElement;
    currentTab = await flushEditorSnapshot(currentTab);
    if (!currentTab) return;
    requestEditorBodyFocus(groupId, currentTab.id, origin);
    window.electronAPI.createQuickEditorWindow({
      content: currentTab.content,
      ...(currentTab.diskContent !== undefined &&
      currentTab.diskContent !== currentTab.content
        ? { diskContent: currentTab.diskContent }
        : {}),
      source: {
        groupId,
        tabId: currentTab.id,
        filePath: currentTab.filePath,
        temporaryTitle: currentTab.temporaryTitle ?? null,
        repositoryRoot,
      },
    });
  }, [flushEditorSnapshot, getTargetTab, groupId, repositoryRoot]);

  const requestDiscard = async () => {
    const current = getTargetTab();
    if (
      !current?.filePath ||
      current.pendingFilePath ||
      current.loadStatus !== "ready"
    )
      return;
    const target = await checkDiscard(current.filePath);
    const latest = getTargetTab();
    if (
      target &&
      latest?.id === current.id &&
      latest.filePath === target.filePath &&
      !latest.pendingFilePath
    )
      setDiscardTarget(target);
  };

  const handleDiscard = useCallback(async () => {
    if (!discardTarget || discardTarget.repositoryRoot !== repositoryRoot)
      return;
    const result = await discardFileChanges(
      repositoryRoot,
      discardTarget.filePath,
      {
        discardWorkingTreeFiles,
        getFileHeadContent,
        getGitStatus,
      },
      { confirmedUntracked: discardTarget.untracked },
    );
    if (!result.success) showAppToast("放弃更改失败");
    else if (result.noChanges) {
      showNoDiffChangesToast();
    }
  }, [
    discardWorkingTreeFiles,
    getFileHeadContent,
    getGitStatus,
    discardTarget,
    repositoryRoot,
  ]);

  return {
    discardTarget,
    requestDiscard,
    handleDiff,
    handleDiscard,
    handleModeToggle,
    handleOpenFloatingWindow,
    handleRevealInFileManager,
    onNewTab,
    onSplitDown,
    onSplitRight,
    revealInFileManagerLabel,
    onDiscardOpenChange: (open: boolean) => {
      if (!open) setDiscardTarget(null);
    },
    showGitActions: isGitRepo && Boolean(tab?.filePath && !tab.pendingFilePath),
    tab,
  };
}
