import { Tooltip } from "@/components/ui/tooltip";
import { DragResizeProvider } from "@/components/drag-resize-provider";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { useEditorStore } from "@/store/editor.store";
import { SettingsPage } from "@/features/settings";
import { SearchModal } from "@/features/search";
import {
  ReminderEditorDialog,
  ReminderListDialog,
  ReminderNotificationToast,
} from "@/features/reminders";
import { ExportController, ExportSuccessToast } from "@/features/export";
import { HomePage } from "@/pages/home";
import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { showAppToast } from "@/lib/app-toast";
import { useUIStore } from "@/store/ui.store";
import { useShortcutsStore } from "@/store/shortcuts.store";
import { useReminderStore } from "@/store/reminder.store";
import { APP_BEHAVIOR_CONFIG } from "@/config/app-behavior";
import { useTheme } from "@/hooks/use-theme";
import { QuickEditorWindow } from "@/features/editor/components/quick-editor-window";
import { editorFindController } from "@/features/editor/lib/editor-find-controller";
import {
  backgroundEditorSaveCoordinator,
  editorSaveCoordinator,
  richDocumentSessionManager,
} from "@/features/editor/lib/editor-runtime";
import { requestEditorViewportPreservation } from "@/features/editor/lib/editor-viewport";
import {
  getEditorDocumentPath,
  matchesEditorDocumentPath,
} from "@/features/editor/lib/editor-document-path";
import { isGitDialogOpen } from "@/features/git/lib/git-dialog";
import type {
  QuickEditorWindowContent,
  ReminderEditorRequest,
  ThemeName,
} from "@shared/types";

const CODE_BLOCK_CURSOR_VISUAL_WIDTH = 2;
const APP_THEME_NAMES: readonly ThemeName[] = [
  "light",
  "dark",
  "minimal",
  "system",
];

type WindowSurfaceProps = {
  children: ReactNode;
};

function WindowSurface({ children }: WindowSurfaceProps) {
  const isWindows = window.electronAPI?.getPlatform?.() === "win32";

  return (
    <div
      className="window-surface-host"
      data-window-platform={isWindows ? "windows" : undefined}
    >
      {children}
    </div>
  );
}

function getInitialReminderWindowTheme(): ThemeName {
  const theme = new URLSearchParams(window.location.search).get("theme");
  return APP_THEME_NAMES.includes(theme as ThemeName)
    ? (theme as ThemeName)
    : "system";
}

function useReminderWindowTheme(): ThemeName {
  const [theme, setTheme] = useState(getInitialReminderWindowTheme);

  useEffect(() => {
    // 独立渲染进程不依赖 localStorage 事件，直接接收主进程转发的应用主题。
    return window.electronAPI.onReminderWindowThemeChanged(setTheme);
  }, []);

  return theme;
}

function getQuickEditorSourceKey(
  source: NonNullable<QuickEditorWindowContent["source"]>,
): string {
  return `${source.groupId}:${source.tabId}:${source.filePath ?? ""}`;
}

function restoreQuickEditorSource(
  content: QuickEditorWindowContent,
  openDraftWhenTargetMissing = true,
): void {
  const state = useEditorStore.getState();
  const source = content.source;
  if (!source) {
    if (openDraftWhenTargetMissing) {
      state.openQuickEditorDraft(content.content);
    }
    return;
  }

  const exactMatch = state.panelGroups
    .find((group) => group.id === source.groupId)
    ?.tabs.find(
      (tab) =>
        tab.id === source.tabId &&
        (tab.filePath === source.filePath ||
          (tab.filePath === null && source.filePath !== null) ||
          (content.previousSource?.tabId === tab.id &&
            content.previousSource.filePath === tab.filePath)),
    );
  const pathMatch = source.filePath
    ? state.panelGroups
        .flatMap((group) =>
          group.tabs.map((tab) => ({ groupId: group.id, tab })),
        )
        .find(({ tab }) => tab.filePath === source.filePath)
    : undefined;
  const target = exactMatch
    ? { groupId: source.groupId, tab: exactMatch }
    : pathMatch;

  if (!target) {
    // 实时同步不应重新打开用户已关闭的来源标签；仅显式返回主窗口时导入草稿。
    if (openDraftWhenTargetMissing) {
      state.openQuickEditorDraft(content.content);
    }
    return;
  }

  if (
    content.baseContent !== undefined &&
    target.tab.content !== content.baseContent &&
    target.tab.content !== content.content
  ) {
    // 对方发出这份快照之后本地已经编辑，等待主进程对本地提交的合并回执。
    if (openDraftWhenTargetMissing)
      state.setActiveTab(target.groupId, target.tab.id);
    return;
  }
  const isNewFileAssociation =
    target.tab.filePath !== source.filePath && source.filePath !== null;
  const targetFilePath = source.filePath ?? target.tab.filePath;
  if (isNewFileAssociation) {
    // 浮窗另存期间主窗可能继续输入，保留冲突的草稿；空白新标签可直接接收正文。
    if (
      target.tab.pendingFilePath ||
      (target.tab.isDirty && target.tab.content !== content.content) ||
      richDocumentSessionManager
        .getRuntime(getEditorDocumentPath(target.tab))
        ?.hasPendingDocumentChange?.()
    )
      return;
    if (
      target.tab.filePath &&
      editorSaveCoordinator.getPendingContent(target.tab.filePath) ===
        content.content
    )
      editorSaveCoordinator.cancel(target.tab.filePath);
    state.setTabFilePath(target.groupId, target.tab.id, source.filePath);
  }

  // 浮窗独立写盘。主窗口已排队或正在写的旧版必须让位于同一份最新快照。
  if (targetFilePath) {
    const pending = editorSaveCoordinator.getPendingContent(targetFilePath);
    if (pending !== null && pending !== content.content) {
      editorSaveCoordinator.schedule(targetFilePath, content.content);
    }
  }

  // 优先恢复原始标签；标签已移动或重建时，再通过文件路径定位同一文档。
  if (target.tab.content !== content.content) {
    if (target.tab.mode === "rich" && targetFilePath) {
      // 浮窗实时同步只替换正文，不应把关联富文本面板视为一次用户触发的刷新。
      requestEditorViewportPreservation(targetFilePath);
    }
    state.setTabContent(target.groupId, target.tab.id, content.content);
    state.syncFileContent(
      targetFilePath ?? getEditorDocumentPath(target.tab),
      content.content,
      target.tab.id,
    );
    if (target.tab.mode === "rich") {
      state.incrementTabReloadKey(target.groupId, target.tab.id);
    }
  }
  if (isNewFileAssociation) {
    state.setTabDirty(target.groupId, target.tab.id, false);
  }
  // 后台同步只更新来源文档；用户显式返回主窗口时才切换到来源标签。
  if (openDraftWhenTargetMissing) {
    state.setActiveTab(target.groupId, target.tab.id);
  }
}

/**
 * 将 KeyboardEvent 转换为内部快捷键字符串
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
  else if (keyName.length === 1) keyName = keyName.toUpperCase();
  else return null;

  if (parts.length === 0) return null;
  parts.push(keyName);
  return parts.join("+");
}

export function App() {
  const windowType = new URLSearchParams(window.location.search).get("window");

  if (windowType === "reminders") return <ReminderWindowApplication />;
  if (windowType === "reminder-editor") {
    return <ReminderEditorWindowApplication />;
  }
  if (windowType === "quick-editor") return <QuickEditorWindowApplication />;
  return <MainApplication />;
}

function MainApplication() {
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const theme = useUIStore((state) => state.theme);
  const isSettingsOpen = useUIStore((state) => state.isSettingsOpen);
  const shortcuts = useShortcutsStore((s) => s.shortcuts);
  const loadReminders = useReminderStore((s) => s.loadReminders);
  const subscribeToReminderChanges = useReminderStore(
    (s) => s.subscribeToReminderChanges,
  );
  const subscribeToReminderTriggers = useReminderStore(
    (s) => s.subscribeToReminderTriggers,
  );
  const receivedQuickEditorContentRef = useRef<QuickEditorWindowContent | null>(
    null,
  );

  // 主窗口使用透明底色，让窗口外层的圆角裁切在所有布局下都能生效。
  useTheme({ transparentBackground: true });

  const reminderShortcutKeys = useMemo(
    () =>
      shortcuts.find((shortcut) => shortcut.id === "openReminderWindow")
        ?.keys ?? [],
    [shortcuts],
  );
  const quickEditorShortcutKeys = useMemo(
    () =>
      shortcuts.find((shortcut) => shortcut.id === "openQuickEditorWindow")
        ?.keys ?? [],
    [shortcuts],
  );

  useEffect(() => {
    // 哈希路由兼容打包后的 file:// 页面，也支持浏览器前进和后退。
    const syncRoute = () =>
      useUIStore.setState({
        isSettingsOpen: window.location.hash === "#/settings",
      });
    syncRoute();
    window.addEventListener("hashchange", syncRoute);
    return () => window.removeEventListener("hashchange", syncRoute);
  }, []);

  // 初始化键盘快捷键
  useKeyboardShortcuts();

  useEffect(() => {
    // 主进程缓存该配置，供新建和已经打开的提醒浮窗使用。
    window.electronAPI.setReminderWindowTheme(theme);
  }, [theme]);

  // 平台判断
  const isMac = useMemo(() => {
    return window.electronAPI?.getPlatform() === "darwin";
  }, []);

  // 构建搜索快捷键集合
  const searchKeyStrings = useMemo(() => {
    const keys = new Set<string>();
    for (const s of shortcuts) {
      if (s.id === "openSearch" || s.id === "openSearchAlt") {
        for (const k of s.keys) {
          keys.add(k);
        }
      }
    }
    return keys;
  }, [shortcuts]);

  const openActiveEditorFind = useCallback(() => {
    const editorState = useEditorStore.getState();
    const activeGroup = editorState.panelGroups.find(
      (group) => group.id === editorState.activeGroupId,
    );
    const tabId = activeGroup?.activeTabId;
    if (!activeGroup || !tabId) return;

    editorFindController.open(activeGroup.id, tabId);
  }, []);

  // 处理搜索快捷键
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (isSettingsOpen) return;

      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        e.key.toLowerCase() === "f"
      ) {
        e.preventDefault();
        if (!isGitDialogOpen()) openActiveEditorFind();
        return;
      }

      const keyString = eventToKeyString(e);
      if (keyString && searchKeyStrings.has(keyString)) {
        e.preventDefault();
        if (!isGitDialogOpen()) setIsSearchOpen(true);
      }
    },
    [openActiveEditorFind, searchKeyStrings, isSettingsOpen],
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleKeyDown]);

  useEffect(() => {
    const getZoomFactor = window.electronAPI?.getZoomFactor;
    if (!getZoomFactor) return;

    let isActive = true;
    let devicePixelRatio = window.devicePixelRatio;
    const syncCodeBlockCursorWidth = () => {
      void getZoomFactor().then((zoomFactor) => {
        if (!isActive || !Number.isFinite(zoomFactor) || zoomFactor <= 0)
          return;

        // Electron 页面缩放会同步压缩 CSS 像素，按缩放比例反向补偿，保持代码光标约 2 个物理像素宽。
        document.documentElement.style.setProperty(
          "--editor-code-block-cursor-width",
          `${CODE_BLOCK_CURSOR_VISUAL_WIDTH / zoomFactor}px`,
        );
      });
    };
    const handleZoomChange = () => {
      if (window.devicePixelRatio === devicePixelRatio) return;
      devicePixelRatio = window.devicePixelRatio;
      syncCodeBlockCursorWidth();
    };

    syncCodeBlockCursorWidth();
    window.addEventListener("resize", handleZoomChange);

    return () => {
      isActive = false;
      window.removeEventListener("resize", handleZoomChange);
      document.documentElement.style.removeProperty(
        "--editor-code-block-cursor-width",
      );
    };
  }, []);

  useEffect(() => {
    void loadReminders();
    const unsubscribeChanges = subscribeToReminderChanges();
    const unsubscribeTriggers = subscribeToReminderTriggers();
    return () => {
      unsubscribeChanges();
      unsubscribeTriggers();
    };
  }, [loadReminders, subscribeToReminderChanges, subscribeToReminderTriggers]);

  useEffect(() => {
    const setGlobalShortcut = window.electronAPI?.setReminderGlobalShortcut;
    if (!setGlobalShortcut) return;

    void setGlobalShortcut(reminderShortcutKeys);
  }, [reminderShortcutKeys]);

  useEffect(() => {
    const setGlobalShortcut = window.electronAPI?.setQuickEditorGlobalShortcut;
    if (!setGlobalShortcut) return;

    void setGlobalShortcut(quickEditorShortcutKeys);
  }, [quickEditorShortcutKeys]);

  useEffect(() => {
    let linkedTabIds: Set<string> | null = null;
    const unsubscribeLinks = window.electronAPI.onQuickEditorLinkedTabsChanged(
      (ids) => {
        linkedTabIds = new Set(ids);
      },
    );
    const unsubscribe = useEditorStore.subscribe((state, previousState) => {
      // 首次查询返回前保留实时同步，之后跳过无浮窗的更新，避免跨进程序列化整篇笔记。
      if (
        linkedTabIds?.size === 0 ||
        state.panelGroups === previousState.panelGroups
      )
        return;
      const currentTabIds = new Set(
        state.panelGroups.flatMap((group) => group.tabs.map((tab) => tab.id)),
      );
      for (const previousGroup of previousState.panelGroups) {
        for (const previousTab of previousGroup.tabs) {
          if (
            currentTabIds.has(previousTab.id) ||
            (linkedTabIds && !linkedTabIds.has(previousTab.id))
          )
            continue;
          // 标签关闭后由主进程保留浮窗和文件写入，但切断回主窗口的实时更新。
          window.electronAPI.detachQuickEditorSource({
            groupId: previousGroup.id,
            tabId: previousTab.id,
            filePath: previousTab.filePath,
          });
        }
      }

      for (const group of state.panelGroups) {
        for (const tab of group.tabs) {
          if (linkedTabIds && !linkedTabIds.has(tab.id)) continue;
          const previousGroup = previousState.panelGroups.find((candidate) =>
            candidate.tabs.some((item) => item.id === tab.id),
          );
          const previousTab = previousGroup?.tabs.find(
            (item) => item.id === tab.id,
          );
          if (!previousTab || !previousGroup) continue;
          const previousSource = {
            groupId: previousGroup.id,
            tabId: tab.id,
            filePath: previousTab.filePath,
          };
          const pathChanged = previousTab.filePath !== tab.filePath;
          const rebind =
            previousGroup.id !== group.id ||
            (pathChanged &&
              tab.filePath &&
              tab.saveAsRevision !== previousTab.saveAsRevision);
          if (pathChanged && !rebind) {
            // 在原标签打开另一份文件时不能将浮窗误绑过去。
            window.electronAPI.detachQuickEditorSource(previousSource);
            continue;
          }
          if (!rebind && previousTab.content === tab.content) continue;
          const source = {
            groupId: group.id,
            tabId: tab.id,
            filePath: tab.filePath,
            ...(rebind
              ? { temporaryTitle: tab.temporaryTitle, repositoryRoot: null }
              : {}),
          };
          const received = receivedQuickEditorContentRef.current;
          if (
            received?.source &&
            received.content === tab.content &&
            getQuickEditorSourceKey(received.source) ===
              getQuickEditorSourceKey(source)
          ) {
            continue;
          }

          window.electronAPI.syncQuickEditorContent({
            content: tab.content,
            baseContent: previousTab.content,
            ...(rebind ? { previousSource } : {}),
            ...((rebind || tab.diskContent === tab.content) &&
            tab.diskContent !== undefined
              ? { diskContent: tab.diskContent }
              : {}),
            source,
          });
        }
      }
    });

    return () => {
      unsubscribeLinks();
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let isActive = true;
    const importContent = (content: QuickEditorWindowContent) => {
      restoreQuickEditorSource(content);
    };
    const consumeContent = () => {
      void window.electronAPI
        .consumeQuickEditorContent()
        .then((content) => {
          if (isActive && content !== null) importContent(content);
        })
        .catch(() => undefined);
    };
    const unsubscribe =
      window.electronAPI.onQuickEditorContentImported(importContent);

    // 初始化和窗口重新获得焦点时都主动拉取，避免一次性 IPC 通知因热重载或切焦而丢失。
    consumeContent();
    window.addEventListener("focus", consumeContent);

    return () => {
      isActive = false;
      unsubscribe();
      window.removeEventListener("focus", consumeContent);
    };
  }, []);

  useEffect(() => {
    const applyLiveContent = (content: QuickEditorWindowContent) => {
      // Zustand 同步分发本次变更，分发结束后立刻释放全文，避免相同快照常驻。
      receivedQuickEditorContentRef.current = content;
      try {
        restoreQuickEditorSource(content, false);
      } finally {
        receivedQuickEditorContentRef.current = null;
      }
    };

    return window.electronAPI.onQuickEditorContentUpdated((content) => {
      if (content.recovery) {
        if (content.conflictPath) {
          showAppToast(
            "两份修改无法自动合并，已在原文件旁保留 " +
              content.conflictPath.split(/[\\/]/).pop(),
          );
        } else {
          useEditorStore.getState().openConflictDraft(content.content);
          showAppToast("两份修改无法自动合并，另一版已保留在“冲突副本”标签。");
        }
        return;
      }
      const source = content.source;
      if (source && content.baseContent !== undefined) {
        const tab = useEditorStore
          .getState()
          .panelGroups.flatMap((g) => g.tabs)
          .find((t) => t.id === source.tabId && t.filePath === source.filePath);
        const path = tab && getEditorDocumentPath(tab);
        if (
          path &&
          richDocumentSessionManager
            .getRuntime(path)
            ?.hasPendingDocumentChange?.()
        ) {
          // 不能用远端消息中断尚未序列化的本地事务。发送本地版本后再校验消息的底稿。
          void richDocumentSessionManager
            .serializePendingChange(path)
            .then(() => {
              if (
                !richDocumentSessionManager
                  .getRuntime(path)
                  ?.hasPendingDocumentChange?.()
              )
                applyLiveContent(content);
            })
            .catch(() => showAppToast("本地修改尚未同步，请先保存或另存。"));
          return;
        }
      }
      applyLiveContent(content);
    });
  }, []);

  useEffect(() => {
    return window.electronAPI.onQuickEditorSaveState?.(
      ({ filePath, error, savedContent }) => {
        if (error !== null || typeof savedContent !== "string") return;
        const state = useEditorStore.getState();
        const tabs = state.panelGroups.flatMap((group) =>
          group.tabs.filter((tab) => matchesEditorDocumentPath(tab, filePath)),
        );
        // 同一路径的保存状态由分栏共享，浮窗回执不能盖过本地尚未同步的输入。
        if (
          !tabs.some((tab) => tab.isDirty) ||
          tabs.some(
            (tab) =>
              !tab.filePath ||
              tab.pendingFilePath ||
              tab.content !== savedContent ||
              editorSaveCoordinator.hasPending(tab.filePath),
          ) ||
          backgroundEditorSaveCoordinator.hasPending(filePath) ||
          richDocumentSessionManager
            .getRuntime(filePath)
            ?.hasPendingDocumentChange?.()
        )
          return;
        state.setFileSaveState(filePath, "clean", null);
      },
    );
  }, []);

  // 监听来自菜单的搜索事件
  useEffect(() => {
    const handleOpenSearch = () => {
      if (!isGitDialogOpen()) setIsSearchOpen(true);
    };
    window.addEventListener("open-search", handleOpenSearch);
    return () => {
      window.removeEventListener("open-search", handleOpenSearch);
    };
  }, []);

  // macOS 原生窗口自带圆角，不需要设置 borderRadius
  // Windows/Linux 无边框窗口需要 borderRadius 来实现圆角效果
  const windowStyle = {
    backgroundColor: "var(--bg-primary)",
    color: "var(--text-primary)",
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: "column" as const,
    overflow: "hidden",
    borderRadius: isMac ? "0" : "10px",
  };

  return (
    <Tooltip.Provider delayDuration={300}>
      <DragResizeProvider>
        <WindowSurface>
          <div className="app-window-surface" style={windowStyle}>
            {/* 保留编辑器实例和滚动位置，路由切换时隐藏工作区。 */}
            <div
              hidden={isSettingsOpen}
              className="min-h-0 flex-1"
              style={{
                display: isSettingsOpen ? "none" : "flex",
                flexDirection: "column",
              }}
            >
              <HomePage />
            </div>
            <SettingsPage />
            <SearchModal
              isOpen={isSearchOpen}
              onClose={() => setIsSearchOpen(false)}
            />
            <ReminderEditorDialog />
            <ReminderListDialog />
            {APP_BEHAVIOR_CONFIG.notifications.showInAppReminderNotification ? (
              <ReminderNotificationToast />
            ) : null}
            <ExportController />
            <ExportSuccessToast />
          </div>
        </WindowSurface>
      </DragResizeProvider>
    </Tooltip.Provider>
  );
}

function ReminderWindowApplication() {
  const [viewKey, setViewKey] = useState(0);
  const loadReminders = useReminderStore((state) => state.loadReminders);
  const subscribeToReminderChanges = useReminderStore(
    (state) => state.subscribeToReminderChanges,
  );
  const openList = useReminderStore((state) => state.openList);
  const theme = useReminderWindowTheme();

  // 独立浮窗使用与主应用相同的主题，并保持透明窗口背景。
  useTheme({ transparentBackground: true, themeOverride: theme });

  useEffect(() => {
    openList();
    window.electronAPI.prewarmReminderEditorWindow?.();
    void loadReminders();
    const unsubscribeChanges = subscribeToReminderChanges();
    const unsubscribeShown = window.electronAPI.onReminderWindowShown?.(() => {
      setViewKey((current) => current + 1);
      openList();
    });

    return () => {
      unsubscribeChanges();
      unsubscribeShown?.();
    };
  }, [loadReminders, openList, subscribeToReminderChanges]);

  return (
    <Tooltip.Provider delayDuration={300}>
      <DragResizeProvider>
        <WindowSurface>
          <ReminderListDialog
            key={viewKey}
            presentation="floating-window"
            onRequestClose={() => window.electronAPI.hideReminderWindow?.()}
          />
        </WindowSurface>
      </DragResizeProvider>
    </Tooltip.Provider>
  );
}

function ReminderEditorWindowApplication() {
  const [activeRequest, setActiveRequest] =
    useState<ReminderEditorRequest | null>(null);
  const [appliedRequestId, setAppliedRequestId] = useState<number | null>(null);
  const loadReminders = useReminderStore((state) => state.loadReminders);
  const isEditorOpen = useReminderStore((state) => state.isEditorOpen);
  const editingReminderId = useReminderStore(
    (state) => state.editingReminderId,
  );
  const openCreateDialog = useReminderStore((state) => state.openCreateDialog);
  const openEditDialog = useReminderStore((state) => state.openEditDialog);
  const theme = useReminderWindowTheme();

  useTheme({ transparentBackground: true, themeOverride: theme });

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = window.electronAPI.onReminderEditorRequested(
      (request) => {
        // 渲染器声明就绪后主进程才会派发请求，此时提醒数据已经可用于初始化表单。
        if (request.reminderId) {
          openEditDialog(request.reminderId);
        } else {
          openCreateDialog();
        }
        setActiveRequest(request);
      },
    );

    void loadReminders().then(() => {
      if (cancelled) return;
      window.electronAPI.notifyReminderEditorRendererReady();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [loadReminders, openCreateDialog, openEditDialog]);

  useEffect(() => {
    if (
      activeRequest === null ||
      !isEditorOpen ||
      editingReminderId !== activeRequest.reminderId ||
      appliedRequestId === activeRequest.requestId
    ) {
      return;
    }

    window.electronAPI.notifyReminderEditorRequestApplied(
      activeRequest.requestId,
    );
    setAppliedRequestId(activeRequest.requestId);
  }, [activeRequest, appliedRequestId, editingReminderId, isEditorOpen]);

  useEffect(() => {
    if (
      activeRequest !== null &&
      appliedRequestId === activeRequest.requestId &&
      !isEditorOpen
    ) {
      window.electronAPI.closeReminderEditorWindow();
    }
  }, [activeRequest, appliedRequestId, isEditorOpen]);

  return (
    <Tooltip.Provider delayDuration={300}>
      <DragResizeProvider>
        <WindowSurface>
          <ReminderEditorDialog
            key={activeRequest?.requestId ?? "prewarm"}
            presentation="floating-window"
          />
        </WindowSurface>
      </DragResizeProvider>
    </Tooltip.Provider>
  );
}

function QuickEditorWindowApplication() {
  useEffect(() => {
    document.title = "快速编辑";
  }, []);

  return (
    <Tooltip.Provider delayDuration={300}>
      <DragResizeProvider>
        <WindowSurface>
          <QuickEditorWindow />
        </WindowSurface>
      </DragResizeProvider>
    </Tooltip.Provider>
  );
}
