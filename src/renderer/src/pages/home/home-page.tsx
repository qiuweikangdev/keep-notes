import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { CircleAlert, Info, Undo2, X } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { DialogResizeHandles } from "@/components/ui/dialog-resize-handles";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { Editor } from "@/features/editor";
import { EditorBridge } from "@/features/editor/components/editor-bridge";
import { useEditorTabActions } from "@/features/editor/lib/use-editor-tab-actions";
import { Sidebar } from "@/components/layout/sidebar";
import { TitleBar } from "@/components/layout/title-bar";
import { createEditorDraft } from "@/features/editor/lib/editor-body-focus";
import { useEditorStore } from "@/store/editor.store";
import { useUIStore } from "@/store/ui.store";
import { usePanel } from "@/hooks/use-panel";
import { useElectron } from "@/hooks/use-electron";
import { useResizableDialog } from "@/hooks/use-resizable-dialog";
import { DiffViewer, DiffPanel } from "@/features/diff";
import {
  DIFF_TOAST_AUTO_CLOSE_MS,
  DIFF_TOAST_EVENT,
  DIFF_NO_CHANGES_MESSAGE,
  isDiffToastDetail,
} from "@/features/diff/lib/diff-toast";
import { areDiffContentsEqual } from "@/features/diff/lib/diff-content";
import { useDiffStore } from "@/store/diff.store";
import { useDiffPanelStore } from "@/features/diff/store/diff-panel.store";
import { useTreeStore } from "@/store/tree.store";
import {
  getDiscardDescription,
  useDiscardRequest,
} from "@/features/editor/lib/use-discard-request";
import { discardFileChanges } from "@/features/editor/lib/discard-file-changes";
import {
  APP_TOAST_EVENT,
  isAppToastDetail,
  type AppToastVariant,
} from "@/lib/app-toast";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  type PointerEventHandler,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { ImagePreviewDialog } from "@/features/image-preview/components/image-preview-dialog";
import { isImageFile } from "@shared/image-file";

export function HomePage() {
  return <HomePageContent />;
}

function HomePageContent() {
  const isMinimal = useUIStore((state) => state.layout === "minimal");
  const workspaceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    const sidebar = workspace?.querySelector<HTMLElement>(
      ".workspace-sidebar-panel",
    );
    if (!workspace || !sidebar) return;
    // 跟随面板的真实边界更新整列材质，覆盖拖拽、收起动画和窗口缩放。
    const syncMaterialWidth = () => {
      const bounds = sidebar.getBoundingClientRect();
      const width =
        bounds.width > 0
          ? bounds.right - workspace.getBoundingClientRect().left
          : 0;
      workspace.style.setProperty("--workspace-sidebar-width", `${width}px`);
    };
    syncMaterialWidth();
    const observer = new ResizeObserver(syncMaterialWidth);
    observer.observe(sidebar);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);
  const {
    panelSize,
    panelRef,
    collapsed,
    toggleCollapse,
    handleLayout,
    handleCollapse,
    handleExpand,
  } = usePanel();
  const [isMaximized] = useState(false);
  const isOpen = useDiffStore((state) => state.isOpen);
  const isLoading = useDiffStore((state) => state.isLoading);
  const oldContent = useDiffStore((state) => state.oldContent);
  const newContent = useDiffStore((state) => state.newContent);
  const oldTitle = useDiffStore((state) => state.oldTitle);
  const newTitle = useDiffStore((state) => state.newTitle);
  const filePath = useDiffStore((state) => state.filePath);
  const diffSource = useDiffStore((state) => state.source);
  const closeDiff = useDiffStore((state) => state.closeDiff);
  const isDiffPanelOpen = useDiffPanelStore((state) => state.isOpen);
  const { contentRef, dragHandleProps, resizeHandleProps } = useResizableDialog(
    { isOpen },
  );
  const [isSidebarResizing, setIsSidebarResizing] = useState(false);

  const electron = useElectron();
  const { loadTree, openFile } = electron;
  const activeGroupId = useEditorStore((state) => state.activeGroupId);
  const editorActions = useEditorTabActions({
    groupId: activeGroupId,
    onNewTab: () => {
      const state = useEditorStore.getState();
      createEditorDraft(state.activeGroupId);
    },
    onSplitRight: () => {
      const state = useEditorStore.getState();
      state.addPanelGroup("horizontal", state.activeGroupId);
    },
    onSplitDown: () => {
      const state = useEditorStore.getState();
      state.addPanelGroup("vertical", state.activeGroupId);
    },
  });
  const repositoryRoot = useTreeStore((state) => state.treeRoot?.key ?? null);
  const [discardTarget, setDiscardTarget] = useState<{
    source: "diff" | "tab";
    untracked?: boolean;
    filePath: string;
    repositoryRoot: string;
  } | null>(null);
  const confirmDiscardOpenRef = useRef(false);
  const tabFilePath = editorActions.tab?.filePath;
  const checkTabDiscard = useDiscardRequest(
    repositoryRoot,
    electron,
    tabFilePath,
  );
  const tabGitActions =
    editorActions.showGitActions &&
    editorActions.tab?.loadStatus !== "loading" &&
    repositoryRoot &&
    tabFilePath
      ?.replaceAll("\\", "/")
      .startsWith(
        repositoryRoot.replaceAll("\\", "/").replace(/\/+$/, "") + "/",
      )
      ? {
          onDiff: editorActions.handleDiff,
          // 确认期间可能切换标签或分屏，固定菜单选中时的文件。
          onRequestDiscard: async () => {
            const target = await checkTabDiscard(tabFilePath);
            if (target) setDiscardTarget({ source: "tab", ...target });
          },
        }
      : undefined;
  const [toast, setToast] = useState<{
    message: string;
    variant: AppToastVariant;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const isMac = useMemo(() => {
    return window.electronAPI?.getPlatform() === "darwin";
  }, []);

  useEffect(() => {
    const applyWindowTarget = async (
      target: ReturnType<typeof window.electronAPI.consumeWindowOpenTarget>,
    ) => {
      if (!target) return;

      if (target.rootPath) await loadTree(target.rootPath);
      if (!target.filePath) return;

      if (target.openInNewTab) {
        await openFile(target.filePath, undefined, { openInNewTab: true });
      } else {
        await openFile(target.filePath);
      }
    };

    void applyWindowTarget(window.electronAPI.consumeWindowOpenTarget());

    return window.electronAPI.onWindowOpenTarget((target) => {
      void applyWindowTarget(target);
    });
  }, [loadTree, openFile]);

  const fileName = filePath?.split(/[\\/]/).pop() || "";

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToastMessage = useCallback(
    (message: string, variant: AppToastVariant = "info") => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ message, variant });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, DIFF_TOAST_AUTO_CLOSE_MS);
    },
    [],
  );

  useEffect(() => {
    const handleDiffToast = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isDiffToastDetail(detail)) return;
      showToastMessage(detail.message);
    };

    const handleAppToast = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isAppToastDetail(detail)) return;
      showToastMessage(detail.message, detail.variant);
    };

    window.addEventListener(DIFF_TOAST_EVENT, handleDiffToast);
    window.addEventListener(APP_TOAST_EVENT, handleAppToast);
    return () => {
      window.removeEventListener(DIFF_TOAST_EVENT, handleDiffToast);
      window.removeEventListener(APP_TOAST_EVENT, handleAppToast);
    };
  }, [showToastMessage]);

  const handleRequestDiscard = useCallback(() => {
    if (!filePath || !repositoryRoot) return;
    if (areDiffContentsEqual(oldContent, newContent)) {
      showToastMessage(DIFF_NO_CHANGES_MESSAGE);
      return;
    }
    confirmDiscardOpenRef.current = true;
    setDiscardTarget({ source: "diff", filePath, repositoryRoot });
  }, [filePath, repositoryRoot, oldContent, newContent, showToastMessage]);

  const handleDiffClose = useCallback(() => {
    // 确认框通过 Portal 打开时会被外层 Dialog 识别为外部交互，此时不能清空差异状态。
    if (confirmDiscardOpenRef.current) return;
    closeDiff();
  }, [closeDiff]);

  const handleConfirmDiscardOpenChange = useCallback((open: boolean) => {
    confirmDiscardOpenRef.current = open;
    if (!open) setDiscardTarget(null);
  }, []);

  useEffect(() => {
    // 差异关闭、切换来源或切换文档后，旧的确认不能作用于新内容。
    if (confirmDiscardOpenRef.current) handleConfirmDiscardOpenChange(false);
  }, [
    isOpen,
    diffSource,
    filePath,
    repositoryRoot,
    handleConfirmDiscardOpenChange,
  ]);

  const handleConfirmDiscard = async () => {
    // 确认期间差异可能已被其他操作消除。
    if (!discardTarget || discardTarget.repositoryRoot !== repositoryRoot)
      return;
    const fromDiff = discardTarget.source === "diff";
    if (fromDiff && areDiffContentsEqual(oldContent, newContent)) {
      showToastMessage(DIFF_NO_CHANGES_MESSAGE);
      return;
    }

    // 只有差异弹窗已经展示了明确差异，标签页入口仍需检查工作区更改。
    const result = await discardFileChanges(
      discardTarget.repositoryRoot,
      discardTarget.filePath,
      electron,
      fromDiff
        ? { skipChangeCheck: true }
        : { confirmedUntracked: discardTarget.untracked },
    );
    if (!result.success) {
      showToastMessage("放弃更改失败", "error");
      return;
    }

    if (result.noChanges) {
      showToastMessage(DIFF_NO_CHANGES_MESSAGE);
      return;
    }

    if (fromDiff) closeDiff();
  };

  return (
    <div
      ref={workspaceRef}
      className="workspace-shell flex h-full min-h-0 w-full flex-col overflow-hidden relative"
      data-native-material={isMac}
      data-sidebar-collapsed={collapsed}
      style={{
        color: "var(--text-primary)",
        borderRadius: isMac ? "0" : isMaximized ? "0" : "10px",
      }}
    >
      <EditorBridge />

      {!isMac && <div className="resize-handle resize-handle-top" />}
      <div className="resize-handle resize-handle-bottom" />
      <div className="resize-handle resize-handle-left" />
      <div className="resize-handle resize-handle-right" />
      {!isMac && <div className="resize-handle resize-handle-top-left" />}
      {!isMac && <div className="resize-handle resize-handle-top-right" />}
      <div className="resize-handle resize-handle-bottom-left" />
      <div className="resize-handle resize-handle-bottom-right" />

      <TitleBar
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
        compactTabs={isMinimal ? null : undefined}
        editorActions={{
          hasActiveTab: Boolean(editorActions.tab),
          isSourceMode: editorActions.tab?.mode === "source",
          isTabLoading: editorActions.tab?.loadStatus === "loading",
          canOpenFloatingWindow: true,
          onOpenFloatingWindow: () => {
            void editorActions.handleOpenFloatingWindow();
          },
          onNewTab: editorActions.onNewTab,
          onModeToggle: editorActions.handleModeToggle,
          onSplitRight: editorActions.onSplitRight,
          onSplitDown: editorActions.onSplitDown,
          gitActions: tabGitActions,
        }}
      />

      <div
        className={cn(
          "workspace-panel-group flex-1 min-h-0 overflow-hidden",
          isSidebarResizing && "workspace-panel-group--resizing",
        )}
      >
        <PanelGroup
          className="workspace-panel-group__inner"
          direction="horizontal"
          onLayout={handleLayout}
        >
          <Panel
            ref={panelRef}
            className="workspace-panel workspace-sidebar-panel"
            id="sidebar"
            defaultSize={panelSize}
            minSize={15}
            collapsedSize={0}
            collapsible
            onCollapse={handleCollapse}
            onExpand={handleExpand}
          >
            <Sidebar collapsed={collapsed} />
          </Panel>
          <PanelResizeHandle
            className="group/resize"
            style={{
              width: "0px",
              minWidth: "0px",
              position: "relative",
              cursor: "col-resize",
            }}
            onDragging={setIsSidebarResizing}
          >
            {isSidebarResizing ? (
              <div
                data-testid="sidebar-panel-resize-divider"
                className="absolute inset-y-0 left-1/2 -translate-x-1/2"
                style={{ width: "3px", backgroundColor: "var(--border-color)" }}
              />
            ) : null}
          </PanelResizeHandle>

          <Panel
            className="workspace-panel workspace-editor-panel"
            minSize={30}
          >
            <div className="workspace-content-surface h-full overflow-hidden">
              <Editor />
            </div>
          </Panel>

          {isDiffPanelOpen && (
            <>
              <PanelResizeHandle
                style={{
                  width: "6px",
                  minWidth: "6px",
                  backgroundColor: "var(--border-color)",
                  cursor: "col-resize",
                  position: "relative",
                }}
                hitAreaMargins={{ coarse: 30, fine: 20 }}
              />
              <Panel
                className="workspace-panel workspace-diff-panel"
                defaultSize={28}
                minSize={18}
                maxSize={50}
              >
                <DiffPanel />
              </Panel>
            </>
          )}
        </PanelGroup>
      </div>

      <ImagePreviewDialog />
      <DiffDialog
        isOpen={isOpen}
        onClose={handleDiffClose}
        contentRef={contentRef}
        dragHandleProps={dragHandleProps}
        resizeHandleProps={resizeHandleProps}
        fileName={fileName}
        isLoading={isLoading}
        oldContent={oldContent}
        newContent={newContent}
        oldTitle={oldTitle}
        newTitle={newTitle}
        filePath={filePath}
        repositoryRoot={repositoryRoot}
        showMutableActions={diffSource === "worktree"}
        onDiscard={handleRequestDiscard}
      />

      <ConfirmDialog
        open={discardTarget !== null}
        onOpenChange={handleConfirmDiscardOpenChange}
        title="确认放弃更改"
        description={getDiscardDescription(discardTarget)}
        variant="warning"
        confirmText="确定"
        onConfirm={handleConfirmDiscard}
      />

      {toast ? (
        <AppToast message={toast.message} variant={toast.variant} />
      ) : null}
    </div>
  );
}

function AppToast({
  message,
  variant,
}: {
  message: string;
  variant: AppToastVariant;
}) {
  const ToastIcon = variant === "error" ? CircleAlert : Info;

  return createPortal(
    <div
      role="status"
      aria-live="polite"
      data-variant={variant}
      className="app-toast pointer-events-none fixed left-1/2 top-14 z-[100] flex w-[calc(100vw-24px)] max-w-[320px] items-center gap-2 rounded-lg px-2.5 py-2 text-sm"
    >
      <span className="app-toast__icon flex h-5 w-5 shrink-0 items-center justify-center">
        <ToastIcon aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
      </span>
      <span className="min-w-0 flex-1 break-words leading-5">{message}</span>
    </div>,
    document.body,
  );
}

// DiffDialog 封装弹窗，使用指针事件实现头部拖拽整个窗口。
function DiffDialog({
  isOpen,
  onClose,
  contentRef,
  dragHandleProps,
  resizeHandleProps,
  fileName,
  isLoading,
  oldContent,
  newContent,
  oldTitle,
  newTitle,
  filePath,
  repositoryRoot,
  showMutableActions,
  onDiscard,
}: {
  isOpen: boolean;
  onClose: () => void;
  contentRef: RefObject<HTMLDivElement | null>;
  dragHandleProps: ReturnType<typeof useResizableDialog>["dragHandleProps"];
  resizeHandleProps: ReturnType<typeof useResizableDialog>["resizeHandleProps"];
  fileName: string;
  isLoading: boolean;
  oldContent: string;
  newContent: string;
  oldTitle: string | null;
  newTitle: string | null;
  filePath: string | null;
  repositoryRoot: string | null;
  showMutableActions: boolean;
  onDiscard: () => void;
}) {
  // 防止弹窗打开时触发的 pointer 事件导致 DismissableLayer 立即关闭弹窗
  const openTimeRef = useRef(0);
  useLayoutEffect(() => {
    if (isOpen) {
      openTimeRef.current = Date.now();
    }
  }, [isOpen]);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        // 弹窗刚打开时（150ms 内），忽略 DismissableLayer 的关闭请求
        if (Date.now() - openTimeRef.current < 150) return;
        onClose();
      }
    },
    [onClose],
  );

  // 按钮阻止事件冒泡，避免触发拖拽
  const stopPropagation: PointerEventHandler = (_e) => _e.stopPropagation();

  return (
    <Dialog.Root modal={false} open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        ref={contentRef}
        showCloseButton={false}
        className="h-[82vh] w-[92vw] max-w-[1200px] flex-col gap-0 overflow-hidden sm:max-w-[1200px]"
        style={{
          display: "flex",
          padding: 0,
          backgroundColor: "var(--bg-primary)",
          border: "1px solid var(--border-color)",
          color: "var(--text-primary)",
        }}
      >
        {/* 头部拖拽区域：使用指针事件直接操作对话框元素的 left/top */}
        <div
          data-dialog-drag-handle
          {...dragHandleProps}
          className="relative z-10 flex flex-shrink-0 select-none items-center gap-2 border-b border-[var(--border-color)] px-4 py-3 pr-12"
          style={{ cursor: "default" }}
        >
          <Dialog.Title className="min-w-0 truncate text-left text-sm font-semibold">
            {fileName || "文件"}差异
          </Dialog.Title>
          {showMutableActions && (
            <Tooltip.Provider delayDuration={200}>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    aria-label="放弃当前文件更改"
                    onFocus={(event) => {
                      // 弹窗自动聚焦时保留按钮焦点，只阻止 Tooltip 的焦点触发。
                      event.preventDefault();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDiscard();
                    }}
                    onPointerDown={stopPropagation}
                    disabled={!(filePath && repositoryRoot)}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--hover-bg)] hover:text-[var(--danger-color)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-color)] disabled:opacity-40"
                  >
                    <Undo2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    className="z-50 rounded-md border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md"
                    side="bottom"
                    sideOffset={5}
                    style={{ borderColor: "var(--border-color)" }}
                  >
                    放弃更改
                    <Tooltip.Arrow className="fill-popover" />
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </Tooltip.Provider>
          )}
        </div>

        <button
          type="button"
          aria-label="关闭"
          title="关闭"
          onClick={onClose}
          className="absolute right-3 top-3 z-30 rounded-sm p-1 opacity-70 transition-opacity hover:opacity-100"
          style={{ color: "var(--text-muted)" }}
        >
          <X className="h-4 w-4" />
        </button>

        <div className="min-h-0 flex-1">
          {isLoading ? (
            <div className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]">
              正在加载差异…
            </div>
          ) : (
            <DiffViewer
              oldContent={oldContent}
              newContent={newContent}
              fileName={fileName}
              oldTitle={oldTitle ?? `${fileName} (HEAD)`}
              newTitle={
                newTitle ??
                `${fileName} (${isImageFile(fileName) ? "工作区" : "编辑器"})`
              }
              reserveDialogResizeHandleSpace
            />
          )}
        </div>

        <DialogResizeHandles resizeHandleProps={resizeHandleProps} />
      </DialogContent>
    </Dialog.Root>
  );
}
