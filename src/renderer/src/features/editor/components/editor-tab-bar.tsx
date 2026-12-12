import { useEditorStore, type EditorTab } from "@/store/editor.store";
import {
  AlertCircle,
  CodeXml,
  FileText,
  FolderSearch,
  GitCompare,
  Pencil,
  PictureInPicture2,
  Plus,
  X,
  SplitSquareVertical,
  SplitSquareHorizontal,
  Undo2,
} from "lucide-react";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useElectron } from "@/hooks/use-electron";
import { showAppToast } from "@/lib/app-toast";
import { getLayoutConfig } from "@/config/layouts";
import { useTreeStore } from "@/store/tree.store";
import { useUIStore } from "@/store/ui.store";
import { CodeResult } from "@/types";
import {
  editorSplitPaintCoordinator,
  editorNavigationPaintCoordinator,
} from "../lib/editor-performance";
import { getEditorDocumentPath } from "../lib/editor-document-path";
import { closeEditorTab } from "../lib/editor-tab-closing";
import { selectTabBarSignature } from "../lib/editor-view-selectors";
import {
  flushEditorChange,
  editorSaveCoordinator,
} from "../lib/editor-runtime";
import { useEditorTabActions } from "../lib/use-editor-tab-actions";
import { EditorToolbar } from "./editor-toolbar";

interface EditorTabBarProps {
  groupId: string;
  reserveWindowActions?: boolean;
  reserveWindowNavigation?: boolean;
}

function matchesRenameTarget(
  tab: EditorTab | undefined,
  path: string | undefined,
): tab is EditorTab {
  // 待加载标签显示的是新文件名，但此时 filePath 仍可能指向旧文件。
  return (
    !!tab &&
    tab.loadStatus !== "loading" &&
    !tab.pendingFilePath &&
    getEditorDocumentPath(tab) === path
  );
}

function getFileNameWithoutExtension(filePath: string): string {
  return (filePath.split(/[\\/]/).pop() ?? "").replace(/\.md$/, "");
}

function buildRenamedFilePath(filePath: string, title: string): string {
  const separatorIndex = Math.max(
    filePath.lastIndexOf("/"),
    filePath.lastIndexOf("\\"),
  );
  return `${filePath.slice(0, separatorIndex + 1)}${title}.md`;
}

type AddPanelGroup = (
  direction: "horizontal" | "vertical",
  targetGroupId?: string,
) => void;

export function splitEditorPanel(
  direction: "horizontal" | "vertical",
  groupId: string,
  addPanelGroup: AddPanelGroup,
): void {
  if (!import.meta.env.DEV) {
    addPanelGroup(direction, groupId);
    return;
  }

  const existingGroupIds = new Set(
    useEditorStore.getState().panelGroups.map((group) => group.id),
  );
  const token = editorSplitPaintCoordinator!.begin();
  try {
    addPanelGroup(direction, groupId);
  } catch (error) {
    editorSplitPaintCoordinator!.cancel(token);
    throw error;
  }

  // 用新面板身份绑定计时，确保只在对应富文本预览提交并完成下一帧后结束。
  const createdGroup = useEditorStore
    .getState()
    .panelGroups.find((group) => !existingGroupIds.has(group.id));
  if (
    !createdGroup ||
    !editorSplitPaintCoordinator!.bindPane(token, createdGroup.id)
  ) {
    editorSplitPaintCoordinator!.cancel(token);
  }
}

export function EditorTabBar({
  groupId,
  reserveWindowActions = false,
  reserveWindowNavigation = false,
}: EditorTabBarProps) {
  useEditorStore(selectTabBarSignature(groupId));
  const layout = useUIStore((state) => state.layout);
  const setActiveTab = useEditorStore((state) => state.setActiveTab);
  const addTab = useEditorStore((state) => state.addTab);
  const addPanelGroup = useEditorStore((state) => state.addPanelGroup);
  const setTabTemporaryTitle = useEditorStore(
    (state) => state.setTabTemporaryTitle,
  );
  const renameFilePath = useEditorStore((state) => state.renameFilePath);
  const setTreeData = useTreeStore((state) => state.setTreeData);
  const setSelectedKey = useTreeStore((state) => state.setSelectedKey);
  const { renameItem } = useElectron();

  const group = useEditorStore
    .getState()
    .panelGroups.find((item) => item.id === groupId);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    tabId: string | null;
    tabWidth: number | null;
    renamePath?: string;
  } | null>(null);
  const [discardTabId, setDiscardTabId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<{
    id: string;
    path: string;
  } | null>(null);
  const renamingTabId = renameTarget?.id;
  const renameValid = matchesRenameTarget(
    group?.tabs.find((tab) => tab.id === renamingTabId),
    renameTarget?.path,
  );
  const [renamingTabWidth, setRenamingTabWidth] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const isRenameComposingRef = useRef(false);
  const isRenameCancelledRef = useRef(false);
  const isRenameSubmittingRef = useRef(false);

  const visibleTitles = group?.tabs
    .map((tab) => tab.pendingFilePath ?? tab.filePath ?? tab.temporaryTitle)
    .join("\u001f");
  useLayoutEffect(() => {
    const list = tabListRef.current;
    if (!list) return;
    const reveal = () => {
      if (list.scrollWidth <= list.clientWidth || !list.clientWidth) return;
      const selected = list.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]',
      );
      if (!selected) return;
      // 新开、切换、改名或缩窄面板后，只移动标签栏，不滚动正文或外层面板。
      const bounds = list.getBoundingClientRect();
      const tab = selected.getBoundingClientRect();
      if (tab.left < bounds.left) list.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right)
        list.scrollLeft += tab.right - bounds.right;
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [group?.activeTabId, visibleTitles, layout]);

  useEffect(() => {
    const list = tabListRef.current;
    if (!list) return;
    const scrollTabs = (event: WheelEvent) => {
      // 普通鼠标滚轮控制横向溢出；触控板横向手势和缩放交给浏览器。
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.deltaX ||
        !event.deltaY
      )
        return;
      const max = list.scrollWidth - list.clientWidth;
      if (max <= 0) return;
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? list.clientWidth
            : 1;
      const next = Math.max(
        0,
        Math.min(max, list.scrollLeft + event.deltaY * unit),
      );
      if (next === list.scrollLeft) return;
      event.preventDefault();
      list.scrollLeft = next;
    };
    list.addEventListener("wheel", scrollTabs, { passive: false });
    return () => list.removeEventListener("wheel", scrollTabs);
  }, [groupId]);

  useLayoutEffect(() => {
    const menu = contextMenuRef.current;
    if (!contextMenu || !menu) return;
    // 键盘菜单和鼠标菜单共用窗口坐标。异步出现 Git 操作时也要重新避让边缘。
    const position = () => {
      const { width, height } = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(4, Math.min(contextMenu.x, window.innerWidth - width - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(contextMenu.y, window.innerHeight - height - 4))}px`;
    };
    position();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(position);
    observer?.observe(menu);
    window.addEventListener("resize", position);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [contextMenu]);

  // 关闭右键菜单
  useEffect(() => {
    if (!contextMenu) return;
    const origin = document.activeElement as HTMLElement | null;
    contextMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const handleClose = () => setContextMenu(null);
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key === "Escape" ||
        (event.key === "Tab" &&
          contextMenuRef.current?.contains(document.activeElement))
      ) {
        event.preventDefault();
        handleClose();
        origin?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("click", handleClose);
    document.addEventListener("contextmenu", handleClose);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("click", handleClose);
      document.removeEventListener("contextmenu", handleClose);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (renamingTabId && !renameValid) {
      isRenameCancelledRef.current = true;
      setRenameTarget(null);
      return;
    }
    if (renamingTabId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingTabId, renameValid]);

  const handleTabClick = (tabId: string) => {
    if (
      import.meta.env.DEV &&
      group?.activeTabId !== tabId &&
      group?.tabs.find((tab) => tab.id === tabId)?.mode === "rich"
    ) {
      const token = editorNavigationPaintCoordinator!.begin(
        "editor:tab-to-paint",
      );
      editorNavigationPaintCoordinator!.bindPane(token, `${groupId}:${tabId}`);
    }
    setActiveTab(groupId, tabId);
  };

  const closeTab = async (tabId: string) => {
    const list = tabListRef.current;
    const keyboardFocus =
      list?.contains(document.activeElement) ||
      contextMenuRef.current?.contains(document.activeElement);
    await closeEditorTab(groupId, tabId);
    if (!keyboardFocus || !list) return;
    // 关闭按钮、菜单和 Delete 键共用焦点恢复。异步保存期间切到正文时不能再抢回焦点。
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      // 关闭分栏最后一个标签会卸载整条标签栏，按最新激活组寻找仍挂载的目标。
      const activeGroup = useEditorStore.getState().activeGroupId;
      const target = list.isConnected
        ? list
        : Array.from(
            document.querySelectorAll<HTMLElement>("[data-editor-tab-group]"),
          ).find((item) => item.dataset.editorTabGroup === activeGroup);
      if (!target) return;
      const selected = target.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]',
      );
      (selected ?? target).focus({ preventScroll: true });
    });
  };

  const handleCloseTab = (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    void closeTab(tabId);
  };

  const handleNewTab = () => {
    // addTab 只切换组内标签，菜单也可从未激活的面板打开。
    const tabId = addTab(groupId);
    setActiveTab(groupId, tabId);
  };

  const handleSplit = (
    direction: "horizontal" | "vertical",
    sourceId?: string | null,
  ) => {
    splitEditorPanel(direction, groupId, (axis, targetGroup) => {
      addPanelGroup(axis, targetGroup, sourceId ?? undefined);
    });
  };

  const {
    confirmDiscard,
    handleDiff,
    handleDiscard,
    handleModeToggle,
    handleOpenFloatingWindow,
    handleRevealInFileManager,
    onNewTab,
    onSplitDown,
    onSplitRight,
    revealInFileManagerLabel,
    setConfirmDiscard,
    showGitActions,
    tab: contextTab,
  } = useEditorTabActions({
    groupId,
    // 确认弹窗关闭右键菜单后仍需锁定原标签，避免误操作当前激活标签。
    tabId: discardTabId ?? contextMenu?.tabId,
    onNewTab: handleNewTab,
    onSplitRight: () => handleSplit("horizontal", contextMenu?.tabId),
    onSplitDown: () => handleSplit("vertical", contextMenu?.tabId),
  });

  // 右键菜单
  const handleContextMenu = (e: React.MouseEvent, tab: EditorTab | null) => {
    e.preventDefault();
    e.stopPropagation();
    const tabWidth = e.currentTarget.getBoundingClientRect().width;
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      tabId: tab?.id ?? null,
      renamePath: tab
        ? (tab.pendingFilePath ?? getEditorDocumentPath(tab))
        : undefined,
      tabWidth: tabWidth > 0 ? tabWidth : null,
    });
  };

  const handleCloseTabFromMenu = () => {
    if (!contextMenu?.tabId) return;
    void closeTab(contextMenu.tabId);
    setContextMenu(null);
  };

  const handleStartRename = () => {
    const tab = group?.tabs.find((item) => item.id === contextMenu?.tabId);
    if (
      isRenameSubmittingRef.current ||
      !matchesRenameTarget(tab, contextMenu?.renamePath)
    )
      return;

    isRenameCancelledRef.current = false;
    setRenamingTabWidth(contextMenu?.tabWidth ?? null);
    setRenameValue(
      tab.filePath
        ? getFileNameWithoutExtension(tab.filePath)
        : (tab.temporaryTitle ?? ""),
    );
    setRenameTarget({ id: tab.id, path: getEditorDocumentPath(tab) });
    setContextMenu(null);
  };

  const handleRenameConfirm = useCallback(async () => {
    if (
      !renamingTabId ||
      isRenameCancelledRef.current ||
      isRenameSubmittingRef.current
    ) {
      return;
    }

    // 编辑框、序列化和写盘可能跨越一次标签复用，提交前始终核对用户开始重命名的文档。
    const readTarget = () => {
      const current = useEditorStore
        .getState()
        .panelGroups.find((item) => item.id === groupId)
        ?.tabs.find((item) => item.id === renamingTabId);
      return !isRenameCancelledRef.current &&
        matchesRenameTarget(current, renameTarget?.path)
        ? current
        : null;
    };
    const tab = readTarget();
    const filePath = tab?.filePath;
    const title = renameValue.trim();
    if (!tab || !title) {
      setRenameTarget(null);
      return;
    }

    if (!filePath) {
      if (title !== tab.temporaryTitle) {
        setTabTemporaryTitle(groupId, renamingTabId, title);
      }
      setRenameTarget(null);
      return;
    }

    if (title === getFileNameWithoutExtension(filePath)) {
      setRenameTarget(null);
      return;
    }

    isRenameSubmittingRef.current = true;
    // 重命名前先写入待保存内容，避免自动保存任务重新创建旧文件。
    try {
      await flushEditorChange(groupId, renamingTabId);
      if (!readTarget()) return;
      const saved = await editorSaveCoordinator.flush(filePath);
      if (!readTarget()) return;
      if (!saved) {
        showAppToast("保存失败，文件尚未重命名。请重试保存后再重命名。");
        return;
      }

      const result = await renameItem(
        filePath,
        title,
        useTreeStore.getState().treeData,
      );
      if (result.code === CodeResult.Success && result.data) {
        const nextPath = buildRenamedFilePath(filePath, title);
        const stillCurrent = readTarget();
        setTreeData(result.data.treeData);
        renameFilePath(filePath, nextPath);
        if (stillCurrent) setSelectedKey(nextPath);
      } else if (result.message) {
        showAppToast(result.message);
      }
    } catch (error) {
      showAppToast(
        error instanceof Error ? error.message : "重命名失败，请重试",
      );
    } finally {
      isRenameSubmittingRef.current = false;
      setRenameTarget(null);
    }
  }, [
    groupId,
    renameFilePath,
    renameItem,
    renameValue,
    renameTarget,
    renamingTabId,
    setTabTemporaryTitle,
    setSelectedKey,
    setTreeData,
  ]);

  const handleRenameKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      const isComposing =
        isRenameComposingRef.current ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229;
      if (isComposing) return;

      if (event.key === "Enter") {
        event.preventDefault();
        void handleRenameConfirm();
      }
      if (event.key === "Escape") {
        isRenameCancelledRef.current = true;
        setRenameTarget(null);
      }
    },
    [handleRenameConfirm],
  );

  if (!group) return null;

  const showToolbarActions =
    getLayoutConfig(layout).tabBarActionPlacement === "toolbar";

  return (
    <div
      className="editor-tab-bar flex min-w-0 h-[35px] flex-shrink-0 items-center relative"
      data-window-actions={reserveWindowActions}
      data-window-navigation={reserveWindowNavigation}
      style={{
        backgroundColor: "var(--bg-primary)",
        borderBottom: group.tabs.length
          ? "1px solid var(--border-color)"
          : "1px solid transparent",
      }}
    >
      {/* 标签页列表 */}
      <div
        ref={tabListRef}
        data-editor-tab-group={groupId}
        role="tablist"
        aria-label="编辑器标签页"
        tabIndex={group.tabs.length === 0 ? 0 : undefined}
        onKeyDown={(event) => {
          if (
            group.tabs.length ||
            !(
              event.key === "ContextMenu" ||
              (event.shiftKey && event.key === "F10")
            )
          )
            return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          setContextMenu({
            x: rect.left,
            y: rect.bottom,
            tabId: null,
            tabWidth: null,
          });
        }}
        className="flex flex-1 min-w-0 overflow-x-auto overflow-y-hidden scrollbar-none h-full"
        onContextMenu={(event) => {
          if (!group.tabs.length) handleContextMenu(event, null);
        }}
      >
        {group.tabs.map((tab) => {
          const displayPath = tab.pendingFilePath ?? tab.filePath;
          const fileName =
            displayPath?.split(/[\\/]/).pop() || tab.temporaryTitle || "未命名";
          const isActive = group.activeTabId === tab.id;

          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              aria-label={fileName}
              title={displayPath ?? fileName}
              tabIndex={isActive ? 0 : -1}
              className="group flex h-full items-center gap-1.5 px-2.5 cursor-pointer border-r relative select-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-color)]"
              style={{
                backgroundColor: isActive
                  ? "color-mix(in srgb, var(--bg-secondary) 55%, var(--bg-primary))"
                  : "transparent",
                borderColor: "var(--border-color)",
                minWidth: "min(120px, 100%)",
                maxWidth:
                  layout === "minimal" && group.tabs.length > 1
                    ? "min(200px, 100% - 8px)"
                    : "min(200px, 100%)",
                width:
                  renamingTabId === tab.id && renamingTabWidth !== null
                    ? `${renamingTabWidth}px`
                    : undefined,
              }}
              onClick={() => handleTabClick(tab.id)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                const index = group.tabs.findIndex(
                  (item) => item.id === tab.id,
                );
                let nextIndex: number | null = null;
                if (event.key === "ArrowRight")
                  nextIndex = (index + 1) % group.tabs.length;
                if (event.key === "ArrowLeft")
                  nextIndex =
                    (index - 1 + group.tabs.length) % group.tabs.length;
                if (event.key === "Home") nextIndex = 0;
                if (event.key === "End") nextIndex = group.tabs.length - 1;
                if (nextIndex !== null) {
                  event.preventDefault();
                  handleTabClick(group.tabs[nextIndex].id);
                  const next =
                    event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
                      '[role="tab"]',
                    )[nextIndex];
                  next?.focus({ preventScroll: true });
                } else if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  handleTabClick(tab.id);
                } else if (event.key === "Delete") {
                  event.preventDefault();
                  void closeTab(tab.id);
                } else if (
                  event.key === "ContextMenu" ||
                  (event.shiftKey && event.key === "F10")
                ) {
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setContextMenu({
                    x: rect.left,
                    y: rect.bottom,
                    tabId: tab.id,
                    renamePath:
                      tab.pendingFilePath ?? getEditorDocumentPath(tab),
                    tabWidth: rect.width,
                  });
                }
              }}
              onContextMenu={(e) => handleContextMenu(e, tab)}
              onMouseEnter={(e) => {
                if (!isActive) {
                  e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                }
              }}
              onMouseLeave={(e) => {
                if (!isActive) {
                  e.currentTarget.style.backgroundColor = "transparent";
                }
              }}
            >
              {tab.saveStatus === "error" ? (
                <AlertCircle
                  role="img"
                  aria-label={tab.errorMessage ?? "保存失败"}
                  className="h-3.5 w-3.5 flex-shrink-0 text-red-500"
                />
              ) : (
                <FileText
                  className="h-3.5 w-3.5 flex-shrink-0"
                  style={{ color: "var(--text-muted)" }}
                />
              )}
              {renamingTabId === tab.id ? (
                <input
                  ref={renameInputRef}
                  value={renameValue}
                  aria-label="重命名文件"
                  className="h-6 min-w-0 flex-1 rounded-sm border border-[var(--accent-color)] bg-[var(--bg-primary)] px-1.5 text-[11px] text-[var(--text-primary)] shadow-[0_0_0_1px_color-mix(in_srgb,var(--accent-color)_18%,transparent)] outline-none"
                  onChange={(event) => setRenameValue(event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={handleRenameKeyDown}
                  onCompositionStart={() => {
                    isRenameComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    isRenameComposingRef.current = false;
                  }}
                  onBlur={() => void handleRenameConfirm()}
                />
              ) : (
                <span
                  className="text-[11px] truncate flex-1"
                  style={{
                    color: isActive
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                  }}
                >
                  {fileName}
                </span>
              )}
              <button
                type="button"
                aria-label={`关闭 ${fileName}`}
                title={`关闭 ${fileName}`}
                tabIndex={isActive ? 0 : -1}
                onClick={(e) => handleCloseTab(e, tab.id)}
                className="flex-shrink-0 rounded p-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:outline focus-visible:outline-2 transition-opacity"
                style={{ color: "var(--text-muted)" }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                  e.currentTarget.style.color = "var(--text-primary)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = "transparent";
                  e.currentTarget.style.color = "var(--text-muted)";
                }}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>

      {showToolbarActions ? (
        <div
          className="flex h-full flex-shrink-0 items-center gap-1 px-1"
          style={{
            borderLeft: group.tabs.length
              ? "1px solid var(--border-color)"
              : "1px solid transparent",
          }}
        >
          <EditorToolbar
            groupId={groupId}
            onNewTab={handleNewTab}
            onSplitRight={() => handleSplit("horizontal")}
            onSplitDown={() => handleSplit("vertical")}
          />
        </div>
      ) : null}

      {/* 右键菜单 */}
      {contextMenu
        ? createPortal(
            <div
              ref={contextMenuRef}
              role="menu"
              aria-label="标签页操作"
              onKeyDown={(event) => {
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    "button:not(:disabled)",
                  ),
                );
                const index = items.indexOf(
                  document.activeElement as HTMLButtonElement,
                );
                const nextIndex =
                  event.key === "ArrowDown"
                    ? (index + 1) % items.length
                    : event.key === "ArrowUp"
                      ? (index - 1 + items.length) % items.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? items.length - 1
                          : null;
                if (nextIndex !== null) {
                  event.preventDefault();
                  items[nextIndex]?.focus();
                }
              }}
              className="fixed z-[100] overflow-y-auto py-1"
              style={{
                minWidth: "min(180px, 100vw - 8px)",
                maxWidth: "calc(100vw - 8px)",
                maxHeight: "calc(100vh - 8px)",
                left: contextMenu.x,
                top: contextMenu.y,
                backgroundColor: "var(--bg-secondary)",
                border: "1px solid var(--border-color)",
                borderRadius: "6px",
                boxShadow: "0 4px 12px rgba(0, 0, 0, 0.15)",
              }}
            >
              {contextTab ? (
                <>
                  <MenuButton
                    icon={<X className="h-3.5 w-3.5" />}
                    onClick={handleCloseTabFromMenu}
                  >
                    关闭
                  </MenuButton>
                  <MenuButton
                    icon={<Pencil className="h-3.5 w-3.5" />}
                    disabled={
                      !matchesRenameTarget(contextTab, contextMenu.renamePath)
                    }
                    onClick={handleStartRename}
                  >
                    重命名
                  </MenuButton>
                  <MenuDivider />
                </>
              ) : null}
              <MenuButton
                icon={<Plus className="h-3.5 w-3.5" />}
                onClick={() => {
                  setContextMenu(null);
                  onNewTab();
                }}
              >
                新建标签页
              </MenuButton>
              {contextTab ? (
                <MenuButton
                  icon={<PictureInPicture2 className="h-3.5 w-3.5" />}
                  disabled={contextTab.loadStatus === "loading"}
                  onClick={() => {
                    setContextMenu(null);
                    void handleOpenFloatingWindow();
                  }}
                >
                  浮动窗口
                </MenuButton>
              ) : null}
              {contextTab?.filePath && !contextTab.pendingFilePath ? (
                <MenuButton
                  icon={<FolderSearch className="h-3.5 w-3.5" />}
                  onClick={() => {
                    setContextMenu(null);
                    handleRevealInFileManager();
                  }}
                >
                  {revealInFileManagerLabel}
                </MenuButton>
              ) : null}
              {contextTab ? (
                <>
                  <MenuDivider />
                  <MenuButton
                    disabled={contextTab.loadStatus === "loading"}
                    icon={
                      contextTab.mode === "source" ? (
                        <FileText className="h-3.5 w-3.5" />
                      ) : (
                        <CodeXml className="h-3.5 w-3.5" />
                      )
                    }
                    onClick={() => {
                      setContextMenu(null);
                      handleModeToggle();
                    }}
                  >
                    {contextTab.mode === "source"
                      ? "切换到富文本模式"
                      : "切换到源码模式"}
                  </MenuButton>
                </>
              ) : null}
              <MenuDivider />
              <MenuButton
                icon={<SplitSquareHorizontal className="h-3.5 w-3.5" />}
                disabled={contextTab?.loadStatus === "loading"}
                onClick={() => {
                  setContextMenu(null);
                  onSplitRight();
                }}
              >
                向右拆分
              </MenuButton>
              <MenuButton
                icon={<SplitSquareVertical className="h-3.5 w-3.5" />}
                disabled={contextTab?.loadStatus === "loading"}
                onClick={() => {
                  setContextMenu(null);
                  onSplitDown();
                }}
              >
                向下拆分
              </MenuButton>
              {showGitActions ? (
                <>
                  <MenuDivider />
                  <MenuButton
                    icon={<GitCompare className="h-3.5 w-3.5" />}
                    onClick={() => {
                      setContextMenu(null);
                      void handleDiff();
                    }}
                  >
                    比较差异
                  </MenuButton>
                  <MenuButton
                    icon={<Undo2 className="h-3.5 w-3.5" />}
                    onClick={() => {
                      if (!contextMenu) return;
                      setDiscardTabId(contextMenu.tabId);
                      setContextMenu(null);
                      setConfirmDiscard(true);
                    }}
                  >
                    放弃更改
                  </MenuButton>
                </>
              ) : null}
            </div>,
            document.body,
          )
        : null}
      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={(open) => {
          setConfirmDiscard(open);
          if (!open) setDiscardTabId(null);
        }}
        title="确认放弃更改"
        description={`确定要放弃 "${contextTab?.filePath?.split(/[\\/]/).pop() ?? "当前文件"}" 的更改吗？`}
        variant="warning"
        confirmText="确定"
        onConfirm={handleDiscard}
      />
    </div>
  );
}

// 菜单按钮组件
function MenuButton({
  icon,
  disabled = false,
  title,
  onClick,
  children,
}: {
  icon?: React.ReactNode;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      role="menuitem"
      tabIndex={-1}
      className="flex items-center gap-2 w-full px-3 py-1.5 text-left text-xs transition-colors focus-visible:bg-[var(--hover-bg)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2"
      style={{
        color: "var(--text-primary)",
        opacity: disabled ? 0.45 : 1,
      }}
      disabled={disabled}
      title={title}
      onClick={onClick}
      onMouseEnter={(e) => {
        e.currentTarget.style.backgroundColor = "var(--accent-color)";
        e.currentTarget.style.color = "white";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.backgroundColor = "transparent";
        e.currentTarget.style.color = "var(--text-primary)";
      }}
    >
      {icon && (
        <span className="w-4 h-4 flex items-center justify-center">{icon}</span>
      )}
      <span>{children}</span>
    </button>
  );
}

// 菜单分隔线
function MenuDivider() {
  return (
    <div
      className="my-1"
      style={{ height: "1px", backgroundColor: "var(--border-color)" }}
    />
  );
}
