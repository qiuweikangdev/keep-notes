import { useEffect, useCallback, useMemo } from "react";
import { useTreeStore } from "@/store/tree.store";
import { useEditorStore } from "@/store/editor.store";
import { useUIStore } from "@/store/ui.store";
import { useElectron } from "@/hooks/use-electron";
import { usePanel } from "@/hooks/use-panel";
import { useTheme } from "@/hooks/use-theme";
import { saveEditorAs } from "@/features/editor/lib/save-editor-as";
import {
  useShortcutsStore,
  type ShortcutAction,
} from "@/store/shortcuts.store";
import {
  editorSaveCoordinator,
  flushEditorChange,
  richDocumentSessionManager,
} from "@/features/editor/lib/editor-runtime";
import { getEditorDocumentPath } from "@/features/editor/lib/editor-document-path";
import { closeEditorTab } from "@/features/editor/lib/editor-tab-closing";
import { isGitDialogOpen } from "@/features/git/lib/git-dialog";

function blocksWorkspaceAction(action: string) {
  // Git 弹窗内保留主题、独立窗口及设置入口，避免操作被遮挡的文档。
  return (
    ![
      "toggleTheme",
      "openReminderWindow",
      "openQuickEditorWindow",
      "openSettings",
    ].includes(action) && isGitDialogOpen()
  );
}

/**
 * 将 KeyboardEvent 转换为内部快捷键字符串
 * 例如按 Ctrl+Shift+L -> "CmdOrCtrl+Shift+L"
 */
function eventToKeyString(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("CmdOrCtrl");
  if (e.shiftKey) parts.push("Shift");
  if (e.altKey) parts.push("Alt");

  let keyName = e.key;
  if (keyName === " ") keyName = "Space";
  else if (keyName === "Escape") keyName = "Escape";
  else if (keyName === "Backspace") keyName = "Backspace";
  else if (keyName === "Delete") keyName = "Delete";
  else if (keyName === "Enter") keyName = "Enter";
  else if (keyName === "Tab") keyName = "Tab";
  else if (keyName.startsWith("Arrow")) keyName = keyName;
  else if (keyName === "/") keyName = "/";
  else if (keyName === "\\") keyName = "\\";
  else if (keyName.length === 1) keyName = keyName.toUpperCase();
  else return null;

  if (parts.length === 0) return null;
  parts.push(keyName);
  return parts.join("+");
}

/** 获取所有快捷键配置并构建 keyString -> action 的映射 */
function useShortcutMap(): Map<string, ShortcutAction> {
  const shortcuts = useShortcutsStore((s) => s.shortcuts);

  return useMemo(() => {
    const map = new Map<string, ShortcutAction>();
    for (const shortcut of shortcuts) {
      for (const keyCombo of shortcut.keys) {
        // 一个快捷键可能有多个绑定，全部注册
        if (!map.has(keyCombo)) {
          map.set(keyCombo, shortcut.id);
        }
      }
    }
    return map;
  }, [shortcuts]);
}

interface SaveTarget {
  groupId: string | null;
  tabId: string | null;
  documentPath: string | null;
  filePath: string | null;
  temporaryTitle: string | null;
  content: string;
}

function getSaveTarget(original?: SaveTarget): SaveTarget | null {
  const state = useEditorStore.getState();
  const group = state.panelGroups.find(
    (item) => item.id === (original ? original.groupId : state.activeGroupId),
  );
  const tab = group?.tabs.find(
    (item) => item.id === (original ? original.tabId : group.activeTabId),
  );
  if (group && tab) {
    // 等待分屏合并或另存为期间，用户可能切换标签，原标签也可能改开其他文件。
    const documentPath = getEditorDocumentPath(tab);
    if (
      tab.pendingFilePath ||
      (original && original.documentPath !== documentPath)
    )
      return null;
    return {
      groupId: group.id,
      tabId: tab.id,
      documentPath,
      filePath: tab.filePath,
      temporaryTitle: tab.temporaryTitle ?? null,
      content: tab.content,
    };
  }

  if (original && (original.tabId || original.filePath !== state.filePath))
    return null;
  return {
    groupId: null,
    tabId: null,
    documentPath: state.filePath,
    filePath: state.filePath,
    temporaryTitle: null,
    content: state.content,
  };
}

function hasPendingRichChange(path: string) {
  return richDocumentSessionManager
    .getRuntime(path)
    ?.hasPendingDocumentChange?.();
}

function markSaveAsSuccess(snapshot: SaveTarget, filePath: string) {
  const target = getSaveTarget(snapshot);
  // 弹窗只写入了打开时的快照，不能把等待期间的新编辑标记为已保存。
  if (
    !target ||
    target.content !== snapshot.content ||
    (target.documentPath && hasPendingRichChange(target.documentPath))
  )
    return;
  const state = useEditorStore.getState();
  if (target.groupId && target.tabId) {
    state.setTabFilePath(
      target.groupId,
      target.tabId,
      filePath,
      snapshot.content,
    );
    if (
      target.filePath &&
      target.filePath !== filePath &&
      editorSaveCoordinator.getPendingContent(target.filePath) ===
        snapshot.content &&
      !useEditorStore
        .getState()
        .panelGroups.some((group) =>
          group.tabs.some((tab) => tab.filePath === target.filePath),
        )
    ) {
      // 旧文件保存失败后另存为，不能继续用旧路径重试这一版内容。
      editorSaveCoordinator.cancel(target.filePath);
    }
    return;
  }

  state.setFilePath(filePath);
  state.setDirty(false);
}

export function useKeyboardShortcuts() {
  const { openFolder } = useElectron();
  const { toggleCollapse } = usePanel();
  const { toggleTheme } = useTheme({ transparentBackground: true });
  const treeRoot = useTreeStore((state) => state.treeRoot);
  const treeData = useTreeStore((state) => state.treeData);
  const setFilePath = useEditorStore((state) => state.setFilePath);
  const resetEditor = useEditorStore((state) => state.resetEditor);
  const isSettingsOpen = useUIStore((state) => state.isSettingsOpen);
  const setSettingsOpen = useUIStore((state) => state.setSettingsOpen);
  const shortcutMap = useShortcutMap();

  const closeActiveEditorTab = useCallback(() => {
    const state = useEditorStore.getState();
    const activeGroup = state.panelGroups.find(
      (group) => group.id === state.activeGroupId,
    );
    if (activeGroup) {
      void closeEditorTab(activeGroup.id, activeGroup.activeTabId);
    } else if (state.filePath) {
      setFilePath(null);
      resetEditor();
    }
  }, [resetEditor, setFilePath]);

  const saveActiveEditorFile = useCallback(async (saveAs = false) => {
    const target = getSaveTarget();
    if (!target) return;
    if (target.groupId && target.tabId) {
      await flushEditorChange(target.groupId, target.tabId);
    }
    // 源码标签没有本地草稿时，同文档的富文本分屏仍可能在等待序列化。
    const path = target.documentPath;
    if (path && hasPendingRichChange(path)) {
      await richDocumentSessionManager.serializePendingChange(path);
      if (hasPendingRichChange(path)) return;
    }

    const snapshot = getSaveTarget(target);
    if (!snapshot) return;
    if (snapshot.filePath && !saveAs) {
      editorSaveCoordinator.schedule(snapshot.filePath, snapshot.content);
      await editorSaveCoordinator.flush(snapshot.filePath);
      return;
    }
    const savedPath = await saveEditorAs(
      snapshot.content,
      snapshot.temporaryTitle,
    );
    if (savedPath) markSaveAsSuccess(snapshot, savedPath);
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      // 设置弹窗打开时禁用全局快捷键
      if (isSettingsOpen) return;

      const keyString = eventToKeyString(e);
      if (!keyString) return;

      const action = shortcutMap.get(keyString);
      if (!action) return;
      if (blocksWorkspaceAction(action)) {
        if (action === "closeTab") e.preventDefault();
        return;
      }

      // 执行对应的快捷键动作
      switch (action) {
        case "newFile":
          e.preventDefault();
          if (treeRoot) {
            const title = prompt("请输入文件名:");
            if (title) {
              window.electronAPI.createFile(treeRoot.key, title, treeData);
            }
          }
          break;

        case "openFolder":
          e.preventDefault();
          openFolder();
          break;

        case "closeTab": {
          e.preventDefault();
          closeActiveEditorTab();
          break;
        }

        case "toggleSidebar":
          e.preventDefault();
          toggleCollapse();
          break;

        case "toggleTheme":
          e.preventDefault();
          toggleTheme();
          break;

        case "saveFile":
          e.preventDefault();
          void saveActiveEditorFile();
          break;

        case "openSearch":
        case "openSearchAlt":
          // 搜索快捷键在 App.tsx 中单独处理（需要设置 state）
          break;

        case "openReminderWindow":
          e.preventDefault();
          window.electronAPI.showReminderWindow?.();
          break;

        case "openQuickEditorWindow":
          e.preventDefault();
          window.electronAPI.showQuickEditorWindow?.();
          break;

        case "navigateBack":
          e.preventDefault();
          window.__navigateBack?.();
          break;

        case "navigateForward":
          e.preventDefault();
          window.__navigateForward?.();
          break;
      }
    },
    [
      shortcutMap,
      openFolder,
      treeRoot,
      treeData,
      toggleCollapse,
      toggleTheme,
      closeActiveEditorTab,
      isSettingsOpen,
      saveActiveEditorFile,
    ],
  );

  // 监听键盘快捷键
  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleKeyDown]);

  // 监听 macOS 应用菜单动作
  useEffect(() => {
    if (!window.electronAPI?.onMenuAction) return;

    const unsubscribe = window.electronAPI.onMenuAction((action) => {
      if (blocksWorkspaceAction(action)) return;
      switch (action) {
        case "newFile":
          if (treeRoot) {
            const title = prompt("请输入文件名:");
            if (title) {
              window.electronAPI.createFile(treeRoot.key, title, treeData);
            }
          }
          break;

        case "openFolder":
          openFolder();
          break;

        case "saveFile":
          void saveActiveEditorFile();
          break;

        case "saveAs":
          void saveActiveEditorFile(true);
          break;

        case "closeTab": {
          closeActiveEditorTab();
          break;
        }

        case "toggleSidebar":
          toggleCollapse();
          break;

        case "openSearch":
          // 触发搜索弹窗 - 通过自定义事件
          window.dispatchEvent(new CustomEvent("open-search"));
          break;

        case "toggleTheme":
          toggleTheme();
          break;

        case "openSettings":
          setSettingsOpen(true);
          break;
      }
    });

    return unsubscribe;
  }, [
    treeRoot,
    treeData,
    openFolder,
    closeActiveEditorTab,
    toggleCollapse,
    toggleTheme,
    setSettingsOpen,
    saveActiveEditorFile,
  ]);
}
