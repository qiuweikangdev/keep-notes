import {
  Minus,
  Square,
  X,
  Settings,
  Sun,
  Moon,
  Search,
  GitBranch,
  GitCompare,
  Undo2,
  ArrowLeft,
  ArrowRight,
  Bell,
  ChevronDown,
  ChevronRight,
  Check,
  CodeXml,
  FileText,
  MoreHorizontal,
  ExternalLink,
  PictureInPicture2,
  Plus,
  SplitSquareHorizontal,
  SplitSquareVertical,
} from "lucide-react";
import { useEditorMenuFocus } from "@/features/editor/lib/editor-body-focus";
import { useUIStore } from "@/store/ui.store";
import { useEditorStore } from "@/store/editor.store";
import { useTheme } from "@/hooks/use-theme";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useCallback,
} from "react";
import type { ReactNode } from "react";
import { showAppToast } from "@/lib/app-toast";
import { useElectron } from "@/hooks/use-electron";
import { useTreeStore } from "@/store/tree.store";
import { useReminderStore } from "@/store/reminder.store";
import { CodeResult } from "@/types";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import {
  resolveEffectiveExternalOpenApp,
  resolveExternalOpenTargetPath,
} from "@/features/external-open/external-open-options";
import { ExternalOpenAppIcon } from "@/features/external-open/external-open-icons";
import { SidebarToggleButton } from "./sidebar-toggle-button";
import {
  MAC_TITLE_BAR_HEIGHT,
  MAC_TRAFFIC_LIGHT_PLACEHOLDER_WIDTH,
  MINIMAL_TITLE_BAR_HEIGHT,
} from "@shared/title-bar";
import type {
  ExternalOpenApp,
  ExternalOpenAppId,
  WindowBounds,
} from "@shared/types";

interface TitleBarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  compactTabs?: ReactNode;
  editorActions?: {
    hasActiveTab: boolean;
    isSourceMode: boolean;
    isTabLoading?: boolean;
    canOpenFloatingWindow: boolean;
    onOpenFloatingWindow: () => void;
    onNewTab: () => void;
    onModeToggle: () => void;
    onSplitRight: () => void;
    onSplitDown: () => void;
    gitActions?: {
      onDiff: () => void;
      onRequestDiscard: () => void;
    };
  };
}

export function TitleBar({
  collapsed,
  onToggleCollapse,
  compactTabs,
  editorActions,
}: TitleBarProps) {
  const isMinimal = compactTabs !== undefined;
  const setSettingsOpen = useUIStore((state) => state.setSettingsOpen);
  const appearance = useEditorStore((state) => state.appearance);
  const setAppearance = useEditorStore((state) => state.setAppearance);
  const { isDark, toggleTheme } = useTheme({ transparentBackground: true });
  const [isGitOpen, setIsGitOpen] = useState(false);
  const [GitPanel, setGitPanel] =
    useState<typeof import("@/features/git").GitPanel>();

  // 首次打开才加载，关闭后保留组件以执行焦点恢复和对话框清理。
  const openGitPanel = async () => {
    if (!GitPanel) {
      try {
        const panel = await import("@/features/git");
        setGitPanel(() => panel.GitPanel);
      } catch {
        showAppToast("Git 面板加载失败，请重试。");
        return;
      }
    }
    setIsGitOpen(true);
  };
  const [gitRoot, setGitRoot] = useState<string | null>(null);
  const [externalOpenApps, setExternalOpenApps] = useState<ExternalOpenApp[]>(
    [],
  );
  const titleBarRef = useRef<HTMLDivElement>(null);
  const { selectBody, onCloseAutoFocus } = useEditorMenuFocus();
  useLayoutEffect(() => {
    const bar = titleBarRef.current;
    const workspace = bar?.closest<HTMLElement>(".workspace-shell");
    if (!bar || !workspace || !isMinimal) return;
    const controls = Array.from(
      bar.querySelectorAll<HTMLElement>(
        ".workspace-title-launcher, .workspace-title-actions",
      ),
    );
    const navigation = bar.querySelector<HTMLElement>(
      ".workspace-title-navigation",
    );
    const sync = () => {
      workspace.style.setProperty(
        "--workspace-actions-width",
        `${controls.reduce((width, control) => width + control.getBoundingClientRect().width, 0)}px`,
      );
      workspace.style.setProperty(
        "--workspace-title-height",
        `${bar.getBoundingClientRect().height}px`,
      );
      workspace.style.setProperty(
        "--workspace-navigation-width",
        `${navigation?.getBoundingClientRect().width ?? 190}px`,
      );
    };
    sync();
    const observer = new ResizeObserver(sync);
    controls.forEach((control) => observer.observe(control));
    observer.observe(bar);
    if (navigation) observer.observe(navigation);
    return () => observer.disconnect();
  }, [isMinimal]);
  const { detectGitRepo, openFile } = useElectron();

  const treeRoot = useTreeStore((state) => state.treeRoot);
  const openReminderList = useReminderStore((state) => state.openList);
  const externalOpenTargetPath = resolveExternalOpenTargetPath(treeRoot?.key);
  const effectiveExternalOpenApp = resolveEffectiveExternalOpenApp(
    externalOpenApps,
    appearance.defaultExternalOpenApp,
  );
  const availableExternalOpenApps = externalOpenApps.filter(
    (app) => app.available,
  );

  // 文件导航历史状态
  const historyRef = useRef<{ files: string[]; index: number }>({
    files: [],
    index: -1,
  });
  const [, forceUpdate] = useState(0);
  const isNavigatingRef = useRef(false);
  // 展开状态保留固定的导航占位，收起状态隐藏箭头以减少顶部空白。
  const showFileHistoryNavigation =
    appearance.showFileHistoryNavigation && !collapsed;

  // 平台判断
  const isMac = useMemo(() => {
    return window.electronAPI?.getPlatform() === "darwin";
  }, []);

  // 标题栏拖拽：手动实现（-webkit-app-region: drag 会阻止 dblclick）
  useEffect(() => {
    const el = titleBarRef.current;
    if (!el) return;

    const DRAG_THRESHOLD = 5;
    let dragging = false;
    let pendingDrag = false;
    let startMouseX = 0;
    let startMouseY = 0;
    let startBounds: WindowBounds | null = null;
    let dragRequestId = 0;

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest("button, [role=tab], input")) return;
      const requestId = ++dragRequestId;
      pendingDrag = false;
      dragging = false;
      startBounds = null;
      startMouseX = e.screenX;
      startMouseY = e.screenY;
      void window.electronAPI.getWindowBounds().then((bounds) => {
        // 鼠标已松开或开始了新一轮拖动时，丢弃迟到的 IPC 结果。
        if (requestId !== dragRequestId) return;
        startBounds = bounds;
        pendingDrag = true;
      });
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!pendingDrag || !startBounds) return;
      const dx = e.screenX - startMouseX;
      const dy = e.screenY - startMouseY;
      if (!dragging) {
        if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD)
          return;
        dragging = true;
      }
      window.electronAPI.moveWindow({
        x: startBounds.x + dx,
        y: startBounds.y + dy,
        width: startBounds.width,
        height: startBounds.height,
      });
    };

    const onMouseUp = () => {
      dragRequestId += 1;
      pendingDrag = false;
      dragging = false;
      startBounds = null;
    };

    el.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      el.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  const workspaceRoot = treeRoot?.key;
  const isGitRepo = !!workspaceRoot && workspaceRoot === gitRoot;
  useEffect(() => {
    // 仅根路径变化时重新检测，避免文件树刷新重复发起请求或旧结果覆盖当前仓库。
    let current = true;
    setGitRoot(null);
    if (!workspaceRoot) return;
    void detectGitRepo(workspaceRoot).then(
      (result) => {
        if (
          current &&
          result.code === CodeResult.Success &&
          result.data?.isGitRepo
        ) {
          setGitRoot(workspaceRoot);
        }
      },
      () => {
        if (current) setGitRoot(null);
      },
    );
    return () => {
      current = false;
    };
  }, [workspaceRoot, detectGitRepo]);

  useEffect(() => {
    let isMounted = true;
    const loadExternalOpenApps = window.electronAPI.listExternalOpenApps;
    if (!loadExternalOpenApps) {
      return () => {
        isMounted = false;
      };
    }

    void loadExternalOpenApps()
      .then((apps) => {
        if (isMounted) {
          setExternalOpenApps(apps);
        }
      })
      .catch((error) => {
        console.error("Failed to load external open apps:", error);
      });

    return () => {
      isMounted = false;
    };
  }, []);

  const handleOpenWithExternalApp = useCallback(
    (appId: ExternalOpenAppId) => {
      if (!externalOpenTargetPath) return;
      void window.electronAPI.openWithExternalApp(
        externalOpenTargetPath,
        appId,
      );
    },
    [externalOpenTargetPath],
  );

  const handleSelectExternalOpenApp = useCallback(
    (appId: ExternalOpenAppId) => {
      setAppearance({ defaultExternalOpenApp: appId });
      handleOpenWithExternalApp(appId);
    },
    [handleOpenWithExternalApp, setAppearance],
  );

  // 添加文件到导航历史
  const addToHistory = useCallback((filePath: string) => {
    // 如果是通过前进/后退触发的，不添加到历史
    if (isNavigatingRef.current) {
      isNavigatingRef.current = false;
      return;
    }
    const history = historyRef.current;
    // 截断当前位置之后的历史记录
    history.files = history.files.slice(0, history.index + 1);
    // 避免连续添加相同的文件
    if (history.files[history.files.length - 1] !== filePath) {
      history.files.push(filePath);
      history.index = history.files.length - 1;
    }
    forceUpdate((n) => n + 1);
  }, []);

  // 返回上一个文件
  const handleGoBack = useCallback(async () => {
    const history = historyRef.current;
    if (history.index > 0) {
      isNavigatingRef.current = true;
      history.index -= 1;
      const targetFile = history.files[history.index];
      forceUpdate((n) => n + 1);
      if (targetFile) {
        await openFile(targetFile);
      }
      isNavigatingRef.current = false;
    }
  }, [openFile]);

  // 前进到下一个文件
  const handleGoForward = useCallback(async () => {
    const history = historyRef.current;
    if (history.index < history.files.length - 1) {
      isNavigatingRef.current = true;
      history.index += 1;
      const targetFile = history.files[history.index];
      forceUpdate((n) => n + 1);
      if (targetFile) {
        await openFile(targetFile);
      }
      isNavigatingRef.current = false;
    }
  }, [openFile]);

  // 暴露导航函数到全局，供快捷键和文件树调用
  useEffect(() => {
    window.__addFileToHistory = addToHistory;
    window.__navigateBack = handleGoBack;
    window.__navigateForward = handleGoForward;
    return () => {
      delete window.__addFileToHistory;
      delete window.__navigateBack;
      delete window.__navigateForward;
    };
  }, [addToHistory, handleGoBack, handleGoForward]);

  return (
    <>
      <div
        ref={titleBarRef}
        data-testid="title-bar"
        className="workspace-title-bar flex flex-shrink-0 items-center select-none"
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button, [role=tab], input"))
            return;
          window.electronAPI.maximizeWindow();
        }}
        style={{
          // macOS 与原生红绿灯共享同一高度基准，避免左上角操作区视觉偏移。
          height: isMinimal
            ? `${isMac ? MAC_TITLE_BAR_HEIGHT : MINIMAL_TITLE_BAR_HEIGHT}px`
            : isMac
              ? `${MAC_TITLE_BAR_HEIGHT}px`
              : "44px",
          backgroundColor: "var(--title-bar-background, var(--bg-primary))",
          borderBottom:
            "var(--title-bar-border, 1px solid var(--border-color))",
        }}
      >
        <div
          className="workspace-title-navigation flex h-full shrink-0 items-center"
          style={
            isMinimal
              ? {
                  width: collapsed ? "auto" : "var(--workspace-sidebar-width)",
                  minWidth: 0,
                  paddingRight: collapsed ? "8px" : 0,
                }
              : undefined
          }
        >
          {/* macOS: 红绿灯按钮区域预留空间（78px），Windows: 无 */}
          {isMac && (
            <div
              data-testid="mac-traffic-light-spacer"
              className="h-full flex-shrink-0"
              style={{ width: `${MAC_TRAFFIC_LIGHT_PLACEHOLDER_WIDTH}px` }}
            />
          )}

          {/* 左侧：侧边栏切换 + 导航箭头 */}
          <div className="flex h-full shrink-0 items-center gap-1 pl-3">
            <SidebarToggleButton
              collapsed={collapsed}
              onClick={onToggleCollapse}
            />
            {showFileHistoryNavigation && (
              <>
                <button
                  disabled={historyRef.current.index <= 0}
                  onClick={handleGoBack}
                  className="flex items-center justify-center w-8 h-8 rounded-md transition-all disabled:opacity-30 disabled:cursor-not-allowed"
                  style={{ color: "var(--text-muted)" }}
                  onMouseEnter={(e) => {
                    if (historyRef.current.index > 0) {
                      e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                      e.currentTarget.style.color = "var(--text-primary)";
                    }
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.backgroundColor = "transparent";
                    e.currentTarget.style.color = "var(--text-muted)";
                  }}
                  title={
                    historyRef.current.index > 0
                      ? "返回上一个文件"
                      : "没有历史记录"
                  }
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <button
                  disabled={
                    historyRef.current.index >=
                    historyRef.current.files.length - 1
                  }
                  onClick={handleGoForward}
                  className="flex items-center justify-center w-8 h-8 rounded-md transition-all disabled:opacity-30 disabled:cursor-not-allowed"
                  style={{ color: "var(--text-muted)" }}
                  onMouseEnter={(e) => {
                    if (
                      historyRef.current.index <
                      historyRef.current.files.length - 1
                    ) {
                      e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                      e.currentTarget.style.color = "var(--text-primary)";
                    }
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.backgroundColor = "transparent";
                    e.currentTarget.style.color = "var(--text-muted)";
                  }}
                  title={
                    historyRef.current.index <
                    historyRef.current.files.length - 1
                      ? "前进下一个文件"
                      : "没有更多记录"
                  }
                >
                  <ArrowRight className="h-4 w-4" />
                </button>
              </>
            )}
          </div>
        </div>
        {/* 简约布局将标签页与操作入口合并，搜索仍可通过快捷键打开。 */}
        {isMinimal && (
          <div
            data-compact-tabs
            className="workspace-compact-tabs min-w-0 flex-1 h-full"
          >
            {compactTabs}
          </div>
        )}
        <div
          className={
            isMinimal
              ? "workspace-title-launcher flex h-full shrink-0 items-center px-1"
              : "flex h-full flex-1 items-center justify-center px-4"
          }
        >
          {!isMinimal && (
            <button
              onClick={() => window.dispatchEvent(new Event("open-search"))}
              className="flex items-center gap-2 h-[28px] w-[280px] max-w-[50%] px-3 rounded-md text-xs transition-all"
              style={{
                backgroundColor: "var(--title-bar-control-bg)",
                color: "var(--text-muted)",
                border: "1px solid transparent",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor =
                  "var(--selection-row-hover)";
                e.currentTarget.style.borderColor = "var(--border-color)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor =
                  "var(--title-bar-control-bg)";
                e.currentTarget.style.borderColor = "transparent";
              }}
            >
              <Search className="h-3.5 w-3.5" />
              <span>搜索文件...</span>
              <kbd
                className="ml-auto text-[10px] px-1.5 py-0.5 rounded"
                style={{
                  backgroundColor: "var(--title-bar-key-bg)",
                  color: "var(--text-muted)",
                }}
              >
                ⌘P
              </kbd>
            </button>
          )}

          {!isMinimal &&
          appearance.showTitleBarQuickLauncher &&
          effectiveExternalOpenApp ? (
            <div
              className="ml-1.5 flex h-[26px] flex-shrink-0 items-center overflow-hidden rounded-md"
              style={{
                backgroundColor: "var(--bg-secondary)",
                border: "1px solid var(--border-color)",
              }}
            >
              <button
                type="button"
                disabled={!externalOpenTargetPath}
                aria-label={`使用 ${effectiveExternalOpenApp.label} 打开`}
                title={`使用 ${effectiveExternalOpenApp.label} 打开`}
                onClick={() =>
                  handleOpenWithExternalApp(effectiveExternalOpenApp.id)
                }
                className="flex h-full w-[26px] items-center justify-center px-0 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                style={{ color: "var(--text-primary)" }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = "transparent";
                }}
              >
                <ExternalOpenAppIcon
                  appId={effectiveExternalOpenApp.id}
                  iconDataUrl={effectiveExternalOpenApp.iconDataUrl}
                  className="h-4 w-4"
                />
              </button>
              <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    disabled={!externalOpenTargetPath}
                    aria-label="选择打开应用"
                    title="选择打开应用"
                    className="flex h-full w-5 items-center justify-center transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                    style={{
                      color: "var(--text-muted)",
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                      e.currentTarget.style.color = "var(--text-primary)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.backgroundColor = "transparent";
                      e.currentTarget.style.color = "var(--text-muted)";
                    }}
                  >
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="end"
                    sideOffset={6}
                    className="z-[9999] min-w-[168px] rounded-lg border p-1 shadow-lg"
                    style={{
                      backgroundColor: "var(--bg-primary)",
                      borderColor: "var(--border-color)",
                    }}
                  >
                    {externalOpenApps
                      .filter((app) => app.available)
                      .map((app) => (
                        <DropdownMenu.Item
                          key={app.id}
                          className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                          style={{ color: "var(--text-primary)" }}
                          onClick={() => handleSelectExternalOpenApp(app.id)}
                        >
                          <ExternalOpenAppIcon
                            appId={app.id}
                            iconDataUrl={app.iconDataUrl}
                            className="h-4 w-4"
                          />
                          <span>{app.label}</span>
                        </DropdownMenu.Item>
                      ))}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          ) : null}
        </div>

        {/* 右侧：Git 图标 + 主题切换 + 窗口控制 */}
        <div className="workspace-title-actions flex h-full items-center gap-1 pr-2">
          {isMinimal && (
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  data-testid="minimal-more-menu-trigger"
                  aria-label="更多操作"
                  title="更多操作"
                  className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors"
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
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  onCloseAutoFocus={onCloseAutoFocus}
                  align="end"
                  sideOffset={6}
                  className="z-[9999] min-w-[160px] overflow-y-auto rounded-lg border p-1 shadow-lg"
                  style={{
                    maxHeight:
                      "var(--radix-dropdown-menu-content-available-height)",
                    backgroundColor: "var(--bg-primary)",
                    borderColor: "var(--border-color)",
                  }}
                >
                  {editorActions ? (
                    <DropdownMenu.Item
                      className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                      style={{ color: "var(--text-primary)" }}
                      onSelect={selectBody(editorActions.onNewTab)}
                    >
                      <Plus className="h-4 w-4" />
                      <span>新建标签页</span>
                    </DropdownMenu.Item>
                  ) : (
                    <DropdownMenu.Item
                      className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                      style={{ color: "var(--text-primary)" }}
                      onSelect={openReminderList}
                    >
                      <Bell className="h-4 w-4" />
                      <span>提醒事项</span>
                    </DropdownMenu.Item>
                  )}
                  {appearance.showTitleBarQuickLauncher && (
                    <>
                      {!editorActions && (
                        <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-color)]" />
                      )}
                      <DropdownMenu.Sub>
                        <DropdownMenu.SubTrigger className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]">
                          <ExternalLink className="h-4 w-4" />
                          <span>打开方式</span>
                          <ChevronRight className="ml-auto h-3.5 w-3.5" />
                        </DropdownMenu.SubTrigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.SubContent
                            sideOffset={4}
                            alignOffset={-4}
                            className="z-[9999] min-w-[168px] rounded-lg border p-1 shadow-lg"
                            style={{
                              backgroundColor: "var(--bg-primary)",
                              borderColor: "var(--border-color)",
                            }}
                          >
                            {availableExternalOpenApps.length > 0 ? (
                              availableExternalOpenApps.map((app) => (
                                <DropdownMenu.Item
                                  key={app.id}
                                  className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                                  style={{ color: "var(--text-primary)" }}
                                  onClick={() =>
                                    handleSelectExternalOpenApp(app.id)
                                  }
                                >
                                  <ExternalOpenAppIcon
                                    appId={app.id}
                                    iconDataUrl={app.iconDataUrl}
                                    className="h-4 w-4"
                                  />
                                  <span className="flex-1">{app.label}</span>
                                  {effectiveExternalOpenApp?.id === app.id && (
                                    <Check className="h-3.5 w-3.5 text-[var(--accent-color)]" />
                                  )}
                                </DropdownMenu.Item>
                              ))
                            ) : (
                              <DropdownMenu.Item
                                disabled
                                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs opacity-60"
                                style={{ color: "var(--text-muted)" }}
                              >
                                暂无可用应用
                              </DropdownMenu.Item>
                            )}
                          </DropdownMenu.SubContent>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Sub>
                    </>
                  )}
                  {editorActions && (
                    <>
                      {editorActions.hasActiveTab && (
                        <>
                          <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-color)]" />
                          <DropdownMenu.Item
                            className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--selection-row-hover)]"
                            style={{ color: "var(--text-primary)" }}
                            disabled={editorActions.isTabLoading}
                            onSelect={selectBody(editorActions.onModeToggle)}
                          >
                            {editorActions.isSourceMode ? (
                              <>
                                <FileText className="h-4 w-4" />
                                <span>切换到富文本模式</span>
                              </>
                            ) : (
                              <>
                                <CodeXml className="h-4 w-4" />
                                <span>切换到源码模式</span>
                              </>
                            )}
                          </DropdownMenu.Item>
                          <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-color)]" />
                          <DropdownMenu.Item
                            className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--selection-row-hover)]"
                            style={{ color: "var(--text-primary)" }}
                            disabled={editorActions.isTabLoading}
                            onSelect={editorActions.onSplitRight}
                          >
                            <SplitSquareHorizontal className="h-4 w-4" />
                            <span>向右拆分</span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[disabled]:opacity-45 data-[highlighted]:bg-[var(--selection-row-hover)]"
                            style={{ color: "var(--text-primary)" }}
                            disabled={editorActions.isTabLoading}
                            onSelect={editorActions.onSplitDown}
                          >
                            <SplitSquareVertical className="h-4 w-4" />
                            <span>向下拆分</span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-color)]" />
                        </>
                      )}
                      {isGitRepo && (
                        <DropdownMenu.Item
                          className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                          style={{ color: "var(--text-primary)" }}
                          onSelect={openGitPanel}
                        >
                          <GitBranch className="h-4 w-4" />
                          <span>Git 操作</span>
                        </DropdownMenu.Item>
                      )}
                      {editorActions.gitActions && (
                        <>
                          <DropdownMenu.Item
                            className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                            style={{ color: "var(--text-primary)" }}
                            onSelect={editorActions.gitActions.onDiff}
                          >
                            <GitCompare className="h-4 w-4" />
                            <span>比较差异</span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                            style={{ color: "var(--text-primary)" }}
                            onSelect={editorActions.gitActions.onRequestDiscard}
                          >
                            <Undo2 className="h-4 w-4" />
                            <span>放弃更改</span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-color)]" />
                        </>
                      )}
                      <DropdownMenu.Item
                        className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                        style={{ color: "var(--text-primary)" }}
                        onSelect={openReminderList}
                      >
                        <Bell className="h-4 w-4" />
                        <span>提醒事项</span>
                      </DropdownMenu.Item>
                      <DropdownMenu.Item
                        disabled={
                          editorActions.isTabLoading ||
                          !editorActions.canOpenFloatingWindow
                        }
                        className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)] data-[disabled]:opacity-45"
                        style={{ color: "var(--text-primary)" }}
                        onSelect={selectBody(
                          editorActions.onOpenFloatingWindow,
                        )}
                      >
                        <PictureInPicture2 className="h-4 w-4" />
                        <span>浮动窗口</span>
                      </DropdownMenu.Item>
                    </>
                  )}
                  {!editorActions && isGitRepo && (
                    <DropdownMenu.Item
                      className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                      style={{ color: "var(--text-primary)" }}
                      onSelect={openGitPanel}
                    >
                      <GitBranch className="h-4 w-4" />
                      <span>Git 操作</span>
                    </DropdownMenu.Item>
                  )}
                  {editorActions && (
                    <DropdownMenu.Separator className="my-1 h-px bg-[var(--border-color)]" />
                  )}
                  <DropdownMenu.Item
                    className="flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[var(--selection-row-hover)]"
                    style={{ color: "var(--text-primary)" }}
                    onSelect={() => setSettingsOpen(true)}
                  >
                    <Settings className="h-4 w-4" />
                    <span>设置</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
          <button
            data-titlebar-secondary-action="true"
            onClick={openReminderList}
            className="flex h-8 w-8 items-center justify-center rounded-lg transition-all"
            style={{ color: "var(--text-muted)" }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = "var(--hover-bg)";
              e.currentTarget.style.color = "var(--text-primary)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = "transparent";
              e.currentTarget.style.color = "var(--text-muted)";
            }}
            title="提醒事项"
          >
            <Bell className="h-4 w-4" />
          </button>

          {/* Git 图标 - 仅在 Git 仓库中显示 */}
          {isGitRepo && (
            <button
              data-titlebar-secondary-action="true"
              onClick={openGitPanel}
              className="flex items-center justify-center w-8 h-8 rounded-lg transition-all"
              style={{ color: "var(--text-muted)" }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                e.currentTarget.style.color = "var(--text-primary)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = "transparent";
                e.currentTarget.style.color = "var(--text-muted)";
              }}
              title="Git 操作"
            >
              <GitBranch className="h-4 w-4" />
            </button>
          )}

          {!isMinimal && (
            <button
              onClick={toggleTheme}
              className="flex items-center justify-center w-8 h-8 rounded-lg transition-all"
              style={{ color: "var(--text-muted)" }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                e.currentTarget.style.color = "var(--text-primary)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = "transparent";
                e.currentTarget.style.color = "var(--text-muted)";
              }}
              title={isDark ? "切换亮色主题" : "切换暗色主题"}
            >
              {isDark ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          )}
          <button
            data-titlebar-secondary-action="true"
            onClick={() => setSettingsOpen(true)}
            className="flex items-center justify-center w-8 h-8 rounded-lg transition-all"
            style={{ color: "var(--text-muted)" }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = "var(--hover-bg)";
              e.currentTarget.style.color = "var(--text-primary)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = "transparent";
              e.currentTarget.style.color = "var(--text-muted)";
            }}
            title="设置"
          >
            <Settings className="h-4 w-4" />
          </button>

          {/* Windows: 显示自定义窗口控制按钮 */}
          {!isMac && (
            <>
              <div
                className="w-[1px] h-5 mx-1"
                style={{ backgroundColor: "var(--border-color)" }}
              />

              <button
                className="flex items-center justify-center w-8 h-8 rounded-lg transition-all"
                style={{ color: "var(--text-muted)" }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                  e.currentTarget.style.color = "var(--text-primary)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = "transparent";
                  e.currentTarget.style.color = "var(--text-muted)";
                }}
                onClick={() => window.electronAPI.minimizeWindow()}
              >
                <Minus className="h-4 w-4" />
              </button>
              <button
                className="flex items-center justify-center w-8 h-8 rounded-lg transition-all"
                style={{ color: "var(--text-muted)" }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = "var(--hover-bg)";
                  e.currentTarget.style.color = "var(--text-primary)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = "transparent";
                  e.currentTarget.style.color = "var(--text-muted)";
                }}
                onClick={() => window.electronAPI.maximizeWindow()}
              >
                <Square className="h-3.5 w-3.5" />
              </button>
              <button
                className="flex items-center justify-center w-8 h-8 rounded-lg transition-all"
                style={{ color: "var(--text-muted)" }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.backgroundColor = "#ff4d4f";
                  e.currentTarget.style.color = "#ffffff";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = "transparent";
                  e.currentTarget.style.color = "var(--text-muted)";
                }}
                onClick={() => window.electronAPI.closeWindow()}
              >
                <X className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Git 面板 */}
      {GitPanel && (
        <GitPanel isOpen={isGitOpen} onClose={() => setIsGitOpen(false)} />
      )}
    </>
  );
}
