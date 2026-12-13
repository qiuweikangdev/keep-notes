import { isImageFile } from "@shared/image-file";
import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useElectron } from "@/hooks/use-electron";
import { flushGitWorkingTree } from "@/features/editor/lib/git-working-tree";
import { useTreeStore } from "@/store/tree.store";
import { useEditorStore } from "@/store/editor.store";
import { useDiffStore } from "@/store/diff.store";
import { showNoDiffContentToast } from "@/features/diff/lib/diff-toast";
import { areDiffContentsEqual } from "@/features/diff/lib/diff-content";
import { CodeResult } from "@/types";
import type {
  GitStatus,
  GitBranch,
  GitCommitOptions,
  GitCommitChangedFile,
  GitCommitDetail,
  GitCommitLogItem,
} from "@/types";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { DialogResizeHandles } from "@/components/ui/dialog-resize-handles";
import { useResizableDialog } from "@/hooks/use-resizable-dialog";
import {
  buildGitFileTree,
  getGitStatusBadge,
  getVisibleGitFilePaths,
} from "../lib/git-status-view";
import type { GitFileTreeNode, GitStatusBadge } from "../lib/git-status-view";
import {
  GIT_STATUS_CHANGE_EVENT,
  isGitStatusChangeDetail,
} from "../lib/git-status-change";
import {
  GitBranch as GitBranchIcon,
  GitCommit,
  Download,
  Upload,
  Send,
  Loader2,
  Plus,
  Check,
  X,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  ExternalLink,
  RotateCcw,
  GitCompare,
  List,
  FolderTree,
  File,
  Folder,
  FolderOpen,
  MinusSquare,
  PlusSquare,
  Pencil,
  Trash2,
} from "lucide-react";

interface GitPanelProps {
  isOpen: boolean;
  onClose: () => void;
}

const normalizePanelGitPath = (filePath: string) =>
  filePath.replace(/\\/g, "/");

const GIT_HISTORY_PAGE_SIZE = 5;
const DISCARD_ALL_CHANGES = "__ALL_GIT_CHANGES__";

type GitPanelTab = "changes" | "history";
type GitFooterOperation = "pull" | "push" | "commit" | "commit-and-push";
type GitChangeSection = "staged" | "unstaged";
type GitOperationPhase = "commit" | "push" | "pull" | "refresh";

const GIT_OPERATION_LABELS: Record<GitOperationPhase, string> = {
  commit: "正在提交更改…",
  push: "正在推送到远程…",
  pull: "正在从远程拉取…",
  refresh: "正在更新文件状态…",
};

const formatGitHistoryDate = (date: string) => {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;

  return parsed.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const getCommitFileStatusMeta = (status: string) => {
  switch (status) {
    case "A":
      return { label: "A", title: "新增文件", color: "#73c991" };
    case "D":
      return { label: "D", title: "文件被删除", color: "#f85149" };
    case "R":
      return { label: "R", title: "文件被重命名", color: "#d29922" };
    case "C":
      return { label: "C", title: "文件被复制", color: "#d29922" };
    case "U":
      return { label: "U", title: "文件有冲突", color: "#f85149" };
    default:
      return { label: "M", title: "文件被修改", color: "#3794ff" };
  }
};

const getCommitFileDisplayPath = (file: GitCommitChangedFile) =>
  file.oldPath ? `${file.oldPath} -> ${file.path}` : file.path;

const isImeCompositionEvent = (event: KeyboardEvent<HTMLInputElement>) =>
  event.nativeEvent.isComposing || event.keyCode === 229;

function GitPanelTooltip({
  label,
  children,
  side = "top",
  align = "center",
  suppressOnClick = false,
}: {
  label: string;
  children: ReactNode;
  side?: "top" | "bottom";
  align?: "center" | "end";
  suppressOnClick?: boolean;
}) {
  const [isVisible, setIsVisible] = useState(false);
  const [isSuppressed, setIsSuppressed] = useState(false);

  const handleShow = () => {
    if (!isSuppressed) {
      setIsVisible(true);
    }
  };

  const handleSuppress = () => {
    if (suppressOnClick) {
      setIsVisible(false);
      setIsSuppressed(true);
    }
  };

  const handleHide = () => {
    setIsVisible(false);
    setIsSuppressed(false);
  };

  return (
    <span
      className={`git-panel-tooltip git-panel-tooltip--${side} git-panel-tooltip--align-${align}${isVisible && !isSuppressed ? " git-panel-tooltip--visible" : ""}${isSuppressed ? " git-panel-tooltip--hidden" : ""}`}
      onMouseEnter={handleShow}
      onFocus={handleShow}
      onPointerDown={handleSuppress}
      onClick={handleSuppress}
      onMouseLeave={handleHide}
      onBlur={() => setIsVisible(false)}
    >
      {children}
      <span className="git-panel-tooltip__content" role="tooltip">
        {label}
      </span>
    </span>
  );
}

interface CreateBranchDialogProps {
  open: boolean;
  branchName: string;
  loading: boolean;
  onBranchNameChange: (branchName: string) => void;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

function CreateBranchDialog({
  open,
  branchName,
  loading,
  onBranchNameChange,
  onOpenChange,
  onConfirm,
}: CreateBranchDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div
      className="contents"
      onClick={(event) => {
        // Portal 内的点击仍会沿 React 组件树冒泡，必须在子弹窗边界阻止关闭 Git 弹窗。
        event.stopPropagation();
      }}
    >
      <Dialog.Root modal={false} open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-git-dialog="create-branch"
          data-dialog-surface="create-branch"
          showCloseButton={false}
          className="w-[calc(100vw-32px)] max-w-[420px] gap-0 overflow-hidden rounded-xl p-0 outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
        >
          <div className="create-branch-dialog__header flex h-14 items-center justify-between border-b px-5">
            <Dialog.Title className="flex items-center gap-2.5 text-sm font-semibold leading-5">
              <GitBranchIcon
                aria-hidden="true"
                className="h-[18px] w-[18px] shrink-0"
                style={{ color: "var(--text-muted)" }}
              />
              创建并检出分支
            </Dialog.Title>
            <Dialog.Close
              aria-label="关闭创建分支弹窗"
              disabled={loading}
              className="-mr-2 flex h-9 w-9 items-center justify-center rounded-md text-[var(--text-muted)] outline-none transition-colors hover:bg-[var(--hover-bg)] hover:text-[var(--text-primary)] focus-visible:ring-1 focus-visible:ring-[var(--accent-color)] disabled:opacity-50"
            >
              <X aria-hidden="true" className="h-5 w-5" />
            </Dialog.Close>
          </div>

          <div className="create-branch-dialog__body px-5 py-4">
            <label
              htmlFor="gitNewBranchName"
              className="mb-1.5 block text-sm font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              分支名称
            </label>
            <input
              ref={inputRef}
              id="gitNewBranchName"
              type="text"
              value={branchName}
              onChange={(event) => onBranchNameChange(event.target.value)}
              onKeyDown={(event) => {
                // 中文输入法确认候选也会触发 Enter，组合输入结束前不能创建分支。
                if (isImeCompositionEvent(event)) return;
                if (event.key !== "Enter") return;

                event.preventDefault();
                onConfirm();
              }}
              placeholder="输入分支名称"
              className="git-dialog-field h-10 w-full rounded-md px-3 text-sm outline-none"
              style={{
                backgroundColor: "var(--bg-primary)",
                border: "1px solid var(--border-color)",
                color: "var(--text-primary)",
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </div>

          <div
            data-dialog-footer="true"
            className="create-branch-dialog__footer dialog-footer-surface flex items-center justify-end gap-2 border-t px-5 py-3"
          >
            <Dialog.Close asChild>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loading}
                className="min-w-[72px]"
              >
                取消
              </Button>
            </Dialog.Close>
            <Button
              type="button"
              size="sm"
              onClick={onConfirm}
              disabled={!branchName.trim() || loading}
              className="min-w-[88px] gap-1.5"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              创建并检出
            </Button>
          </div>
        </DialogContent>
      </Dialog.Root>
    </div>
  );
}

export function GitPanel({ isOpen, onClose }: GitPanelProps) {
  const {
    detectGitRepo,
    getBranches,
    switchBranch,
    createBranch,
    renameBranch,
    deleteBranch,
    getGitStatus,
    addFilesToStaging,
    unstageFiles,
    commitChanges,
    pushToRemote,
    pullFromRemote,
    discardChanges,
    openFile: openFileInEditor,
    refreshCurrentWorkspace,
    getFileHeadContent,
    getCommitHistory,
    getCommitDetail,
    getCommitFileContent,
  } = useElectron();
  const treeRoot = useTreeStore((state) => state.treeRoot);
  const setSelectedKey = useTreeStore((state) => state.setSelectedKey);
  const expandedKeys = useTreeStore((state) => state.expandedKeys);
  const setExpandedKeys = useTreeStore((state) => state.setExpandedKeys);

  const [isGitRepo, setIsGitRepo] = useState<boolean | null>(null);
  const [currentBranch, setCurrentBranch] = useState("");
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [loading, setLoading] = useState(false);
  const [activeFooterOperation, setActiveFooterOperation] =
    useState<GitFooterOperation | null>(null);
  const [operationPhase, setOperationPhase] =
    useState<GitOperationPhase | null>(null);
  const [isGitInfoLoading, setIsGitInfoLoading] = useState(false);
  const [showBranchList, setShowBranchList] = useState(false);
  const [showCreateBranch, setShowCreateBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [renamingBranchName, setRenamingBranchName] = useState("");
  const [branchNameDraft, setBranchNameDraft] = useState("");
  const [branchToDelete, setBranchToDelete] = useState("");
  const branchMenuRef = useRef<HTMLDivElement>(null);
  const commitMessageRef = useRef<HTMLTextAreaElement>(null);
  const previousFocusedElementRef = useRef<HTMLElement | null>(null);
  const [message, setMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [stagedFiles, setStagedFiles] = useState<Set<string>>(new Set());
  const [confirmDialog, setConfirmDialog] = useState<{
    open: boolean;
    filePath: string;
  }>({ open: false, filePath: "" });
  const [treeView, setTreeView] = useState(false);
  const [activeTab, setActiveTab] = useState<GitPanelTab>("changes");
  const [commitHistory, setCommitHistory] = useState<GitCommitLogItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyHasMore, setHistoryHasMore] = useState(true);
  const [selectedCommitHash, setSelectedCommitHash] = useState("");
  const [selectedCommitDetail, setSelectedCommitDetail] =
    useState<GitCommitDetail | null>(null);
  const [commitDetailLoading, setCommitDetailLoading] = useState(false);
  const [expandedSections, setExpandedSections] = useState({
    staged: true,
    unstaged: true,
  });
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const openDiff = useDiffStore((state) => state.openDiff);
  const closeDiff = useDiffStore((state) => state.closeDiff);
  const updateContent = useDiffStore((state) => state.updateContent);

  const currentDir = treeRoot?.key || "";
  const getCurrentDir = useCallback(() => currentDir, [currentDir]);
  const canPush = !loading && (gitStatus?.ahead ?? 0) > 0;
  const isMainDialogOpen = isOpen && isGitRepo !== false;
  const { contentRef, dragHandleProps, resizeHandleProps } = useResizableDialog(
    {
      isOpen: isMainDialogOpen,
      minWidth: 480,
      minHeight: 360,
    },
  );

  const resetPanelState = useCallback(() => {
    setIsGitRepo(null);
    setCurrentBranch("");
    setBranches([]);
    setGitStatus(null);
    setCommitMessage("");
    setIncludeUntracked(true);
    setLoading(false);
    setActiveFooterOperation(null);
    setOperationPhase(null);
    setIsGitInfoLoading(false);
    setShowBranchList(false);
    setShowCreateBranch(false);
    setNewBranchName("");
    setRenamingBranchName("");
    setBranchNameDraft("");
    setBranchToDelete("");
    setMessage(null);
    setStagedFiles(new Set());
    setConfirmDialog({ open: false, filePath: "" });
    setTreeView(false);
    setActiveTab("changes");
    setCommitHistory([]);
    setHistoryLoading(false);
    setHistoryHasMore(true);
    setSelectedCommitHash("");
    setSelectedCommitDetail(null);
    setCommitDetailLoading(false);
    setExpandedSections({ staged: true, unstaged: true });
    setExpandedDirs(new Set());
    closeDiff();
  }, [closeDiff]);

  const refreshGitStatus = useCallback(
    async (dir: string): Promise<void> => {
      try {
        const statusResult = await getGitStatus(dir);
        if (statusResult?.code !== CodeResult.Success || !statusResult.data) {
          return;
        }

        setGitStatus(statusResult.data);
        setStagedFiles(new Set(statusResult.data.staged));
      } catch {
        // 状态读取失败不应把已经成功的提交或推送误报为失败。
        console.warn("[Git operation] 文件状态刷新失败");
      }
    },
    [getGitStatus],
  );

  const loadGitInfo = useCallback(async () => {
    const dir = getCurrentDir();
    if (!dir) {
      setIsGitRepo(false);
      return;
    }

    try {
      setLoading(true);
      setIsGitInfoLoading(true);
      const detectResult = await detectGitRepo(dir);
      if (detectResult?.code === CodeResult.Success && detectResult.data) {
        setIsGitRepo(detectResult.data.isGitRepo);
        if (detectResult.data.isGitRepo) {
          const [branchResult] = await Promise.all([
            getBranches(dir),
            refreshGitStatus(dir),
          ]);
          if (branchResult?.code === CodeResult.Success && branchResult.data) {
            setBranches(branchResult.data);
            const current = branchResult.data.find((b) => b.current);
            if (current) {
              setCurrentBranch(current.name);
            }
          }
        }
      } else {
        setIsGitRepo(false);
      }
    } catch (error) {
      console.error("加载 Git 信息失败:", error);
      setIsGitRepo(false);
    } finally {
      setLoading(false);
      setIsGitInfoLoading(false);
    }
  }, [getCurrentDir, detectGitRepo, getBranches, refreshGitStatus]);

  useEffect(() => {
    if (isOpen) {
      previousFocusedElementRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      resetPanelState();
      loadGitInfo();
      return;
    }

    previousFocusedElementRef.current?.focus();
    previousFocusedElementRef.current = null;
  }, [isOpen, resetPanelState, loadGitInfo]);

  useEffect(() => {
    if (!isMainDialogOpen || activeTab !== "changes") return;
    commitMessageRef.current?.focus();
  }, [activeTab, isMainDialogOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (showCreateBranch || confirmDialog.open) return;
      // 分支名称输入框会自行处理 Escape，用它保留当前浮层便于继续操作。
      if (renamingBranchName) return;

      if (showBranchList) {
        setShowBranchList(false);
        setRenamingBranchName("");
        setBranchNameDraft("");
        return;
      }

      event.preventDefault();
      onClose();
    };

    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [
    confirmDialog.open,
    isOpen,
    onClose,
    renamingBranchName,
    showBranchList,
    showCreateBranch,
  ]);

  useEffect(() => {
    if (!showBranchList) return;

    // 点击分支菜单以外的区域时关闭浮层，保持与编辑器原生菜单一致的交互。
    const handlePointerDown = (event: PointerEvent) => {
      // 删除确认框通过 Portal 渲染；确认期间不能把弹窗交互误判为菜单外部点击。
      if (branchToDelete) return;
      if (branchMenuRef.current?.contains(event.target as Node)) return;
      setShowBranchList(false);
      setRenamingBranchName("");
      setBranchNameDraft("");
    };

    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [showBranchList, branchToDelete]);

  useEffect(() => {
    if (!isOpen) return;

    const handleGitStatusChange = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (
        !isGitStatusChangeDetail(detail) ||
        detail.repositoryRoot !== getCurrentDir()
      ) {
        return;
      }

      // 文件变化只影响状态，避免重复检测仓库及枚举分支，也避免重置操作中的 loading。
      void refreshGitStatus(getCurrentDir());
    };

    window.addEventListener(GIT_STATUS_CHANGE_EVENT, handleGitStatusChange);
    return () => {
      window.removeEventListener(
        GIT_STATUS_CHANGE_EVENT,
        handleGitStatusChange,
      );
    };
  }, [isOpen, getCurrentDir, refreshGitStatus]);

  const loadCommitHistory = useCallback(
    async (mode: "reset" | "append" = "reset") => {
      const dir = getCurrentDir();
      if (!dir || historyLoading) return;

      const skip = mode === "append" ? commitHistory.length : 0;

      try {
        setHistoryLoading(true);
        const result = await getCommitHistory(dir, skip, GIT_HISTORY_PAGE_SIZE);
        if (result.code === CodeResult.Success && result.data) {
          setCommitHistory((prev) =>
            mode === "append" ? [...prev, ...result.data!] : result.data!,
          );
          setHistoryHasMore(result.data.length === GIT_HISTORY_PAGE_SIZE);
          if (mode === "reset") {
            setSelectedCommitHash("");
            setSelectedCommitDetail(null);
          }
        } else {
          showMessage("error", result.message || "加载 Git 历史失败");
        }
      } catch (error) {
        showMessage("error", "加载 Git 历史失败");
      } finally {
        setHistoryLoading(false);
      }
    },
    [getCurrentDir, historyLoading, commitHistory.length, getCommitHistory],
  );

  useEffect(() => {
    if (
      isOpen &&
      isGitRepo &&
      activeTab === "history" &&
      commitHistory.length === 0 &&
      !historyLoading
    ) {
      loadCommitHistory("reset");
    }
  }, [
    isOpen,
    isGitRepo,
    activeTab,
    commitHistory.length,
    historyLoading,
    loadCommitHistory,
  ]);

  const handleSelectCommit = useCallback(
    async (commit: GitCommitLogItem) => {
      const dir = getCurrentDir();
      if (!dir) return;
      if (selectedCommitHash === commit.hash && selectedCommitDetail) return;

      setSelectedCommitHash(commit.hash);
      setCommitDetailLoading(true);
      setSelectedCommitDetail(null);

      try {
        const result = await getCommitDetail(dir, commit.hash);
        if (result.code === CodeResult.Success && result.data) {
          setSelectedCommitDetail(result.data);
        } else {
          showMessage("error", result.message || "加载提交详情失败");
        }
      } catch (error) {
        showMessage("error", "加载提交详情失败");
      } finally {
        setCommitDetailLoading(false);
      }
    },
    [getCurrentDir, selectedCommitHash, selectedCommitDetail, getCommitDetail],
  );

  const handleSwitchTab = useCallback((nextTab: GitPanelTab) => {
    setActiveTab(nextTab);
    if (nextTab === "history") {
      setSelectedCommitHash("");
      setSelectedCommitDetail(null);
      setCommitDetailLoading(false);
    }
  }, []);

  // 切换目录展开状态
  const toggleDir = useCallback((dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
      }
      return next;
    });
  }, []);

  const toggleSection = useCallback((section: "staged" | "unstaged") => {
    setExpandedSections((prev) => ({
      ...prev,
      [section]: !prev[section],
    }));
  }, []);

  // 切换文件暂存状态
  const saveWorkingTree = useCallback(async (dir: string, files?: string[]) => {
    if (await flushGitWorkingTree(dir, files)) return true;
    showMessage("error", "文档尚未保存或工作区已切换，已取消 Git 操作");
    return false;
  }, []);

  const toggleFileStaging = useCallback(
    async (filePath: string, section: GitChangeSection) => {
      const dir = getCurrentDir();
      if (!dir) return;

      try {
        if (section === "staged") {
          // 取消暂存
          const result = await unstageFiles(dir, [filePath]);
          if (result.code === CodeResult.Success) {
            await refreshGitStatus(dir);
          }
        } else {
          // 添加到暂存区
          if (!(await saveWorkingTree(dir, [filePath]))) return;
          const result = await addFilesToStaging(dir, [filePath]);
          if (result.code === CodeResult.Success) {
            await refreshGitStatus(dir);
          }
        }
      } catch (error) {
        showMessage("error", "操作失败");
      }
    },
    [
      getCurrentDir,
      addFilesToStaging,
      unstageFiles,
      refreshGitStatus,
      saveWorkingTree,
    ],
  );

  const handleSwitchBranch = useCallback(
    async (branchName: string) => {
      const dir = getCurrentDir();
      if (!dir) return;
      if (branchName === currentBranch) {
        setShowBranchList(false);
        return;
      }

      try {
        setLoading(true);
        if (!(await saveWorkingTree(dir))) return;
        const result = await switchBranch(dir, branchName);
        if (result.code === CodeResult.Success) {
          setCurrentBranch(branchName);
          setShowBranchList(false);
          await Promise.all([loadGitInfo(), refreshCurrentWorkspace(dir)]);
          showMessage("success", `已切换到分支: ${branchName}`);
        } else {
          showMessage("error", result.message || "切换分支失败");
        }
      } catch (error) {
        showMessage("error", "切换分支失败");
      } finally {
        setLoading(false);
      }
    },
    [
      getCurrentDir,
      currentBranch,
      switchBranch,
      loadGitInfo,
      refreshCurrentWorkspace,
      saveWorkingTree,
    ],
  );

  const handleCreateBranch = useCallback(async () => {
    if (!newBranchName.trim()) return;
    const dir = getCurrentDir();
    if (!dir) return;

    try {
      setLoading(true);
      if (!(await saveWorkingTree(dir))) return;
      const result = await createBranch(dir, newBranchName.trim());
      if (result.code === CodeResult.Success) {
        setCurrentBranch(newBranchName.trim());
        setNewBranchName("");
        setShowCreateBranch(false);
        await Promise.all([loadGitInfo(), refreshCurrentWorkspace(dir)]);
        showMessage("success", `已创建并切换到分支: ${newBranchName.trim()}`);
      } else {
        showMessage("error", result.message || "创建分支失败");
      }
    } catch (error) {
      showMessage("error", "创建分支失败");
    } finally {
      setLoading(false);
    }
  }, [
    getCurrentDir,
    createBranch,
    loadGitInfo,
    newBranchName,
    refreshCurrentWorkspace,
    saveWorkingTree,
  ]);

  const handleCreateBranchDialogOpenChange = useCallback(
    (open: boolean) => {
      if (!open && loading) return;
      setShowCreateBranch(open);
      if (!open) setNewBranchName("");
    },
    [loading],
  );

  const handleRenameBranch = useCallback(async () => {
    const nextBranchName = branchNameDraft.trim();
    if (
      !renamingBranchName ||
      !nextBranchName ||
      nextBranchName === renamingBranchName
    ) {
      return;
    }
    const dir = getCurrentDir();
    if (!dir) return;

    try {
      setLoading(true);
      const result = await renameBranch(
        dir,
        renamingBranchName,
        nextBranchName,
      );
      if (result.code === CodeResult.Success) {
        if (currentBranch === renamingBranchName) {
          setCurrentBranch(nextBranchName);
        }
        setRenamingBranchName("");
        setBranchNameDraft("");
        await loadGitInfo();
        showMessage(
          "success",
          `已将分支 ${renamingBranchName} 重命名为 ${nextBranchName}`,
        );
      } else {
        showMessage("error", result.message || "重命名分支失败");
      }
    } catch (error) {
      showMessage("error", "重命名分支失败");
    } finally {
      setLoading(false);
    }
  }, [
    branchNameDraft,
    renamingBranchName,
    getCurrentDir,
    renameBranch,
    currentBranch,
    loadGitInfo,
  ]);

  const handleDeleteBranch = useCallback(async () => {
    const branchName = branchToDelete;
    if (!branchName || branchName === currentBranch) return;
    const dir = getCurrentDir();
    if (!dir) return;

    try {
      setLoading(true);
      const result = await deleteBranch(dir, branchName);
      if (result.code === CodeResult.Success) {
        setBranchToDelete("");
        await loadGitInfo();
        showMessage("success", `已删除分支: ${branchName}`);
      } else {
        showMessage("error", result.message || "删除分支失败");
      }
    } catch (error) {
      showMessage("error", "删除分支失败");
    } finally {
      setLoading(false);
    }
  }, [branchToDelete, currentBranch, getCurrentDir, deleteBranch, loadGitInfo]);

  const handlePush = useCallback(async () => {
    const dir = getCurrentDir();
    if (!dir || !canPush) return;

    try {
      setLoading(true);
      setActiveFooterOperation("push");
      setOperationPhase("push");
      const result = await pushToRemote(dir);
      if (result.code === CodeResult.Success) {
        showMessage("success", "推送成功");
        setOperationPhase("refresh");
        await refreshGitStatus(dir);
      } else {
        showMessage("error", result.message || "推送失败");
      }
    } catch (error) {
      showMessage("error", "推送失败");
    } finally {
      setActiveFooterOperation(null);
      setOperationPhase(null);
      setLoading(false);
    }
  }, [canPush, getCurrentDir, pushToRemote, refreshGitStatus]);

  const handlePull = useCallback(async () => {
    const dir = getCurrentDir();
    if (!dir) return;

    try {
      setLoading(true);
      setActiveFooterOperation("pull");
      setOperationPhase("pull");
      if (!(await saveWorkingTree(dir))) return;
      const result = await pullFromRemote(dir);
      if (result.code === CodeResult.Success) {
        showMessage("success", "拉取成功");
        setOperationPhase("refresh");
        await Promise.all([loadGitInfo(), refreshCurrentWorkspace(dir)]);
      } else {
        showMessage("error", result.message || "拉取失败");
      }
    } catch (error) {
      showMessage("error", "拉取失败");
    } finally {
      setActiveFooterOperation(null);
      setOperationPhase(null);
      setLoading(false);
    }
  }, [
    getCurrentDir,
    pullFromRemote,
    loadGitInfo,
    refreshCurrentWorkspace,
    saveWorkingTree,
  ]);

  const showMessage = (type: "success" | "error", text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 3000);
  };

  // 打开文件
  const handleOpenFile = useCallback(
    async (filePath: string) => {
      const dir = getCurrentDir();
      if (!dir) return;

      // 关闭弹窗
      onClose();

      // 构造完整路径，使用与 treeRoot.key 相同的分隔符
      const sep = dir.includes("\\") ? "\\" : "/";
      const normalizedFile = filePath.replace(/[/\\]/g, sep);
      const fullPath = dir + sep + normalizedFile;

      // 展开所有父目录，使文件在树中可见
      const parts = fullPath.split(/[/\\]/);
      const newExpanded = new Set(expandedKeys);
      let current = parts[0];
      for (let i = 1; i < parts.length - 1; i++) {
        current += sep + parts[i];
        newExpanded.add(current);
      }
      setExpandedKeys(Array.from(newExpanded));

      // 高亮并打开文件
      setSelectedKey(fullPath);
      await openFileInEditor(fullPath);
    },
    [
      getCurrentDir,
      onClose,
      setSelectedKey,
      openFileInEditor,
      expandedKeys,
      setExpandedKeys,
    ],
  );

  // 处理 diff 比较
  const handleDiffFile = useCallback(
    async (filePath: string, variant: GitChangeSection, isDeleted = false) => {
      const dir = getCurrentDir();
      if (!dir) return;

      try {
        const sep = dir.includes("\\") ? "\\" : "/";
        const normalizedFile = filePath.replace(/[/\\]/g, sep);
        const fullPath = dir + sep + normalizedFile;

        const readGitContent = async (source: "HEAD" | "INDEX") => {
          const result = await getFileHeadContent(dir, filePath, source);
          if (result.imagePreviewError) throw new Error(result.message);
          return result.code === CodeResult.Success ? (result.data ?? "") : "";
        };
        const readWorkingContent = async () => {
          if (isDeleted) return "";
          if (isImageFile(filePath)) {
            const source =
              await window.electronAPI.loadImageAsDataUrl(fullPath);
            if (!source) throw new Error("图片无法加载");
            return source;
          }

          const matchedTab = useEditorStore
            .getState()
            .panelGroups.flatMap((group) => group.tabs)
            .find((tab) => tab.filePath === fullPath);
          if (matchedTab?.content) {
            return matchedTab.content;
          }

          return window.electronAPI.readFile(fullPath);
        };

        // 已暂存比较 HEAD 与 INDEX；未暂存比较 INDEX 与工作区，避免部分暂存文件混入另一侧改动。
        const [baseContent, changedContent] =
          variant === "staged"
            ? await Promise.all([
                readGitContent("HEAD"),
                readGitContent("INDEX"),
              ])
            : await Promise.all([
                readGitContent("INDEX"),
                readWorkingContent(),
              ]);

        if (areDiffContentsEqual(baseContent, changedContent)) {
          showNoDiffContentToast();
          return;
        }

        if (isImageFile(filePath)) {
          openDiff(filePath, baseContent, changedContent, {
            oldTitle: variant === "staged" ? "HEAD" : "暂存区",
            newTitle: variant === "staged" ? "暂存区" : "工作区",
          });
        } else {
          openDiff(filePath, baseContent, changedContent);
        }
        updateContent(baseContent, changedContent);
      } catch (error) {
        console.error("Failed to read file for diff:", error);
        showMessage("error", "加载文件差异失败");
        closeDiff();
      }
    },
    [getCurrentDir, openDiff, updateContent, closeDiff, getFileHeadContent],
  );

  const handleDiffCommitFile = useCallback(
    async (file: GitCommitChangedFile) => {
      const dir = getCurrentDir();
      if (!dir || !selectedCommitHash) return;

      const displayPath = getCommitFileDisplayPath(file);
      openDiff(displayPath, "", "", {
        source: "history",
        ...(isImageFile(file.path)
          ? { oldTitle: "父提交", newTitle: "当前提交" }
          : {}),
      });

      try {
        const result = await getCommitFileContent(
          dir,
          selectedCommitHash,
          file.path,
          file.status,
          file.oldPath,
        );
        if (result.code === CodeResult.Success && result.data) {
          updateContent(result.data.oldContent, result.data.newContent);
        } else {
          closeDiff();
          showMessage("error", result.message || "加载提交文件差异失败");
        }
      } catch (error) {
        console.error("Failed to read commit file for diff:", error);
        closeDiff();
        showMessage("error", "加载提交文件差异失败");
      }
    },
    [
      getCurrentDir,
      selectedCommitHash,
      openDiff,
      getCommitFileContent,
      updateContent,
      closeDiff,
    ],
  );

  // 放弃更改 - 打开确认弹窗
  const handleDiscardChanges = useCallback((filePath: string) => {
    setConfirmDialog({ open: true, filePath });
  }, []);

  const allFiles = useMemo(() => {
    if (!gitStatus) return [];

    return getVisibleGitFilePaths(gitStatus).map((path) => ({
      path,
      badge: getGitStatusBadge(gitStatus, path),
    }));
  }, [gitStatus]);
  const allFilePaths = useMemo(
    () => allFiles.map((file) => file.path),
    [allFiles],
  );
  const stagedFilePathSet = useMemo(
    () => new Set(Array.from(stagedFiles).map(normalizePanelGitPath)),
    [stagedFiles],
  );
  const isFileStaged = useCallback(
    (filePath: string) =>
      stagedFilePathSet.has(normalizePanelGitPath(filePath)),
    [stagedFilePathSet],
  );
  const stagedFilePaths = useMemo(
    () => allFilePaths.filter((path) => isFileStaged(path)),
    [allFilePaths, isFileStaged],
  );
  const partiallyStagedFilePathSet = useMemo(() => {
    if (!gitStatus) return new Set<string>();

    // Git 短状态的两列分别表示暂存区和工作区；两列都有状态时，同一文件需要在两个分组中同时展示。
    return new Set(
      gitStatus.files
        .filter(
          (file) =>
            ![" ", "?", "!"].includes(file.index) &&
            ![" ", "!"].includes(file.working_dir),
        )
        .map((file) => normalizePanelGitPath(file.path)),
    );
  }, [gitStatus]);
  const unstagedFilePaths = useMemo(
    () =>
      allFilePaths.filter(
        (path) =>
          !isFileStaged(path) ||
          partiallyStagedFilePathSet.has(normalizePanelGitPath(path)),
      ),
    [allFilePaths, isFileStaged, partiallyStagedFilePathSet],
  );
  const isInitialGitInfoLoading =
    (isGitInfoLoading || isGitRepo === null) && gitStatus === null;
  const isRefreshingGitStatus = isGitInfoLoading && gitStatus !== null;
  const modifiedCount =
    allFiles.filter((file) => file.badge?.kind === "modified").length || 0;
  const addedCount =
    allFiles.filter((file) => file.badge?.kind === "added").length || 0;
  const deletedCount =
    allFiles.filter((file) => file.badge?.kind === "deleted").length || 0;
  const fileBadgeMap = useMemo(() => {
    const badgeMap = new Map<string, GitStatusBadge | null>();
    allFiles.forEach((file) => {
      badgeMap.set(file.path, file.badge);
      badgeMap.set(normalizePanelGitPath(file.path), file.badge);
    });
    return badgeMap;
  }, [allFiles]);
  const canCommit =
    !loading &&
    allFiles.length > 0 &&
    (includeUntracked || stagedFilePaths.length > 0);

  const handleCommit = useCallback(
    async (pushAfterCommit: boolean = false) => {
      const dir = getCurrentDir();
      if (!dir) return;

      const message =
        commitMessage.trim() || new Date().toLocaleString("zh-CN");

      try {
        setLoading(true);
        setActiveFooterOperation(
          pushAfterCommit ? "commit-and-push" : "commit",
        );
        setOperationPhase("commit");
        // 仅提交暂存区时不触碰工作区，避免把部分暂存的剩余改动带入提交。
        if (includeUntracked && !(await saveWorkingTree(dir, allFilePaths)))
          return;
        const options: GitCommitOptions = {
          message,
          // 本地提交成功后再启动推送，让失败重试只重试网络阶段。
          push: false,
          // 状态列表已经包含当前所有待提交文件，按路径暂存可避免 `git add .` 扫描整个工作区。
          files: includeUntracked ? allFilePaths : [],
        };
        const result = await commitChanges(dir, options);
        if (result.code === CodeResult.Success) {
          setCommitMessage("");
          setCommitHistory([]);
          setHistoryHasMore(true);
          setSelectedCommitHash("");
          setSelectedCommitDetail(null);
          if (pushAfterCommit) {
            setOperationPhase("push");
            try {
              const pushResult = await pushToRemote(dir);
              if (pushResult.code === CodeResult.Success) {
                showMessage("success", "提交并推送成功");
              } else {
                showMessage(
                  "error",
                  `提交成功，但推送失败：${pushResult.message || "请点击推送重试"}`,
                );
              }
            } catch {
              showMessage("error", "提交成功，但推送失败，请点击推送重试");
            }
          } else {
            showMessage("success", "提交成功");
          }
          // 推送立即接在提交之后，最后统一刷新；推送失败也要同步本地已提交的状态。
          setOperationPhase("refresh");
          await refreshGitStatus(dir);
        } else {
          showMessage("error", result.message || "提交失败");
        }
      } catch (error) {
        showMessage("error", "提交失败");
      } finally {
        setActiveFooterOperation(null);
        setOperationPhase(null);
        setLoading(false);
      }
    },
    [
      getCurrentDir,
      commitMessage,
      includeUntracked,
      allFilePaths,
      saveWorkingTree,
      commitChanges,
      pushToRemote,
      refreshGitStatus,
    ],
  );

  // 获取目录下所有文件路径
  const getFilesInDir = useCallback(
    (dirPath: string): string[] => {
      const normalizedDir = normalizePanelGitPath(dirPath);
      return allFilePaths.filter((filePath) =>
        normalizePanelGitPath(filePath).startsWith(normalizedDir + "/"),
      );
    },
    [allFilePaths],
  );

  // 切换目录下所有文件的暂存状态
  const toggleDirStaging = useCallback(
    async (dirPath: string, section: GitChangeSection) => {
      const dir = getCurrentDir();
      if (!dir) return;

      const normalizedDir = normalizePanelGitPath(dirPath);
      const sectionFiles =
        section === "staged" ? stagedFilePaths : unstagedFilePaths;
      const files = sectionFiles.filter((filePath) =>
        normalizePanelGitPath(filePath).startsWith(normalizedDir + "/"),
      );
      if (files.length === 0) return;

      try {
        if (section === "staged") {
          // 取消暂存所有文件
          const result = await unstageFiles(dir, files);
          if (result.code === CodeResult.Success) {
            await refreshGitStatus(dir);
          }
        } else {
          // 暂存所有文件
          if (!(await saveWorkingTree(dir, files))) return;
          const result = await addFilesToStaging(dir, files);
          if (result.code === CodeResult.Success) {
            await refreshGitStatus(dir);
          }
        }
      } catch (error) {
        showMessage("error", "操作失败");
      }
    },
    [
      getCurrentDir,
      stagedFilePaths,
      unstagedFilePaths,
      saveWorkingTree,
      addFilesToStaging,
      unstageFiles,
      refreshGitStatus,
    ],
  );

  const stageFiles = useCallback(
    async (files: string[]) => {
      const dir = getCurrentDir();
      if (!dir || files.length === 0) return;

      try {
        if (!(await saveWorkingTree(dir, files))) return;
        const result = await addFilesToStaging(dir, files);
        if (result.code === CodeResult.Success) {
          await refreshGitStatus(dir);
        } else {
          showMessage("error", result.message || "暂存失败");
        }
      } catch (error) {
        showMessage("error", "暂存失败");
      }
    },
    [addFilesToStaging, getCurrentDir, refreshGitStatus, saveWorkingTree],
  );

  const unstageSelectedFiles = useCallback(
    async (files: string[]) => {
      const dir = getCurrentDir();
      if (!dir || files.length === 0) return;

      try {
        const result = await unstageFiles(dir, files);
        if (result.code === CodeResult.Success) {
          await refreshGitStatus(dir);
        } else {
          showMessage("error", result.message || "取消暂存失败");
        }
      } catch (error) {
        showMessage("error", "取消暂存失败");
      }
    },
    [getCurrentDir, unstageFiles, refreshGitStatus],
  );

  // 放弃目录下所有文件的更改
  const handleDiscardDirChanges = useCallback(
    (dirPath: string) => {
      const unstagedPathSet = new Set(
        unstagedFilePaths.map(normalizePanelGitPath),
      );
      const files = getFilesInDir(dirPath).filter((filePath) =>
        unstagedPathSet.has(normalizePanelGitPath(filePath)),
      );
      if (files.length === 0) return;
      setConfirmDialog({ open: true, filePath: dirPath + "/*" });
    },
    [getFilesInDir, unstagedFilePaths],
  );

  const handleDiscardAllChanges = useCallback(() => {
    if (unstagedFilePaths.length === 0) return;
    setConfirmDialog({ open: true, filePath: DISCARD_ALL_CHANGES });
  }, [unstagedFilePaths.length]);

  // 确认放弃更改
  const confirmDiscardChanges = useCallback(async () => {
    const filePath = confirmDialog.filePath;
    const dir = getCurrentDir();
    if (!dir) return;

    setConfirmDialog({ open: false, filePath: "" });

    // 获取当前编辑器中打开的文件路径，用于后续刷新
    const { filePath: editorFilePath } = useEditorStore.getState();

    try {
      // 处理目录级别或全部未暂存文件的放弃更改
      if (filePath === DISCARD_ALL_CHANGES || filePath.endsWith("/*")) {
        const unstagedPathSet = new Set(
          unstagedFilePaths.map(normalizePanelGitPath),
        );
        const files =
          filePath === DISCARD_ALL_CHANGES
            ? unstagedFilePaths
            : getFilesInDir(filePath.slice(0, -2)).filter((candidate) =>
                unstagedPathSet.has(normalizePanelGitPath(candidate)),
              );

        let successCount = 0;
        for (const file of files) {
          const result = await discardChanges(dir, file);
          if (result.code === CodeResult.Success) {
            successCount++;
          }
        }

        if (successCount === files.length) {
          showMessage(
            "success",
            filePath === DISCARD_ALL_CHANGES
              ? "已放弃所有更改"
              : "已放弃目录下所有更改",
          );
        } else {
          showMessage(
            "success",
            `已放弃 ${successCount}/${files.length} 个文件的更改`,
          );
        }

        // 如果编辑器中打开的文件在该目录下，重新读取内容
        if (
          editorFilePath &&
          files.some((f) => {
            const normalizedEditor = editorFilePath.replace(/[/\\]/g, "/");
            const normalizedFile = f.replace(/[/\\]/g, "/");
            const fullFile = (dir + "/" + f).replace(/[/\\]/g, "/");
            return (
              normalizedEditor === normalizedFile ||
              normalizedEditor === fullFile
            );
          })
        ) {
          const sep = dir.includes("\\") ? "\\" : "/";
          const normalizedFile = editorFilePath.replace(/[/\\]/g, sep);
          await openFileInEditor(normalizedFile);
        }
      } else {
        // 单文件只恢复工作区版本，主进程会保留该文件已有的暂存内容。
        const result = await discardChanges(dir, filePath);
        if (result.code === CodeResult.Success) {
          showMessage("success", "已放弃更改");
        } else {
          showMessage("error", result.message || "放弃更改失败");
          return;
        }

        // 如果编辑器中打开的正是该文件，重新读取最新内容
        if (editorFilePath) {
          const sep = dir.includes("\\") ? "\\" : "/";
          const normalizedEditor = editorFilePath.replace(/[/\\]/g, sep);
          const normalizedTarget = (dir + sep + filePath).replace(
            /[/\\]/g,
            sep,
          );
          if (normalizedEditor === normalizedTarget) {
            await openFileInEditor(normalizedEditor);
          }
        }
      }

      await loadGitInfo();
      await refreshCurrentWorkspace(dir);
    } catch (error) {
      showMessage("error", "放弃更改失败");
    }
  }, [
    confirmDialog,
    getCurrentDir,
    discardChanges,
    loadGitInfo,
    refreshCurrentWorkspace,
    getFilesInDir,
    unstagedFilePaths,
    openFileInEditor,
  ]);

  const renderStatusBadge = (badge: GitStatusBadge | null | undefined) => {
    if (!badge) return <span className="w-4 shrink-0" aria-hidden="true" />;

    return (
      <span
        className="w-4 shrink-0 text-center text-xs font-semibold"
        style={{ color: badge.color }}
        title={`${badge.label}: ${badge.title}`}
        aria-label={badge.title}
      >
        {badge.label}
      </span>
    );
  };

  const renderFileActions = (
    filePath: string,
    variant: GitChangeSection,
    isDeleted: boolean,
  ) => (
    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
      <GitPanelTooltip label="查看差异" side="bottom">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            handleDiffFile(filePath, variant, isDeleted);
          }}
          data-theme-control="true"
          className="rounded p-1 transition-colors hover:bg-[var(--hover-bg)]"
          style={{ color: "var(--text-muted)" }}
          aria-label="查看差异"
        >
          <GitCompare className="h-3.5 w-3.5" />
        </button>
      </GitPanelTooltip>
      {!isDeleted ? (
        <GitPanelTooltip label="打开文件" side="bottom">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              handleOpenFile(filePath);
            }}
            data-theme-control="true"
            className="rounded p-1 transition-colors hover:bg-[var(--hover-bg)]"
            style={{ color: "var(--text-muted)" }}
            aria-label="打开文件"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        </GitPanelTooltip>
      ) : null}
      {variant === "unstaged" ? (
        <GitPanelTooltip label="放弃更改" side="bottom">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              handleDiscardChanges(filePath);
            }}
            data-theme-control="true"
            className="rounded p-1 transition-colors hover:bg-[var(--hover-bg)]"
            style={{ color: "var(--text-muted)" }}
            aria-label="放弃更改"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </GitPanelTooltip>
      ) : null}
    </div>
  );

  const renderFileRow = (
    filePath: string,
    label: string,
    variant: GitChangeSection,
    depth = 0,
    showTreeGuide = false,
  ) => {
    const badge = fileBadgeMap.get(filePath);
    const normalizedPath = normalizePanelGitPath(filePath);
    const isStagedSection = variant === "staged";
    const rawStatus = gitStatus?.files.find(
      (file) => normalizePanelGitPath(file.path) === normalizedPath,
    );
    const sectionStatus =
      variant === "staged" ? rawStatus?.index : rawStatus?.working_dir;
    const isDeleted =
      sectionStatus === "D" || (!rawStatus && badge?.kind === "deleted");

    return (
      <div
        key={filePath}
        role="button"
        tabIndex={0}
        onClick={() => handleDiffFile(filePath, variant, isDeleted)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleDiffFile(filePath, variant, isDeleted);
          }
        }}
        className="group flex h-9 cursor-pointer items-center border-b pr-4 text-sm transition-colors hover:bg-[var(--hover-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-color)] focus-visible:ring-inset"
        style={{
          borderColor: "var(--border-color)",
          paddingLeft: `${12 + depth * 18}px`,
        }}
      >
        {showTreeGuide ? <span className="w-3.5 shrink-0" /> : null}
        <input
          type="checkbox"
          checked={isStagedSection}
          onClick={(event) => event.stopPropagation()}
          onChange={() => toggleFileStaging(filePath, variant)}
          className="mr-2 h-3.5 w-3.5 shrink-0 cursor-pointer rounded"
          style={{ accentColor: "var(--accent-color)" }}
          title={isStagedSection ? "取消暂存" : "暂存更改"}
        />
        <File
          className="mr-2 h-4 w-4 shrink-0"
          style={{ color: "var(--text-muted)" }}
        />
        <span
          className="min-w-0 flex-1 truncate"
          style={{
            color: isDeleted ? "var(--text-muted)" : "var(--text-primary)",
            textDecoration: isDeleted ? "line-through" : "none",
          }}
          title={filePath}
        >
          {label}
        </span>
        <div className="ml-2 flex shrink-0 items-center gap-1">
          {renderFileActions(filePath, variant, isDeleted)}
          {renderStatusBadge(badge)}
        </div>
      </div>
    );
  };

  const renderTreeNode = (
    node: GitFileTreeNode,
    variant: GitChangeSection,
    depth = 0,
  ) => {
    if (node.isFile) {
      return renderFileRow(node.path, node.name, variant, depth, true);
    }

    const isExpanded = expandedDirs.has(node.path);
    const isStagedSection = variant === "staged";

    return (
      <div key={node.path}>
        <div
          className="group flex h-9 items-center border-b pr-4 text-sm transition-colors hover:bg-[var(--hover-bg)]"
          style={{
            borderColor: "var(--border-color)",
            paddingLeft: `${12 + depth * 18}px`,
          }}
        >
          <button
            type="button"
            onClick={() => toggleDir(node.path)}
            data-theme-control="true"
            className="mr-1 rounded transition-colors hover:bg-[var(--hover-bg)]"
            style={{ color: "var(--text-muted)" }}
            aria-label={isExpanded ? "收起目录" : "展开目录"}
          >
            <ChevronRight
              className="h-3.5 w-3.5 transition-transform"
              style={{
                transform: isExpanded ? "rotate(90deg)" : "rotate(0deg)",
              }}
            />
          </button>
          <input
            type="checkbox"
            checked={isStagedSection}
            onChange={() => toggleDirStaging(node.path, variant)}
            className="mr-2 h-3.5 w-3.5 shrink-0 cursor-pointer rounded"
            style={{ accentColor: "var(--accent-color)" }}
            title={isStagedSection ? "取消暂存目录" : "暂存目录更改"}
          />
          {isExpanded ? (
            <FolderOpen
              className="mr-2 h-4 w-4 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          ) : (
            <Folder
              className="mr-2 h-4 w-4 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          )}
          <span
            className="min-w-0 flex-1 truncate"
            style={{ color: "var(--text-primary)" }}
            title={node.path}
          >
            {node.name}
          </span>
          {variant === "unstaged" ? (
            <GitPanelTooltip label="放弃目录更改" side="bottom">
              <button
                type="button"
                onClick={() => handleDiscardDirChanges(node.path)}
                data-theme-control="true"
                className="ml-2 rounded p-1 opacity-0 transition-colors transition-opacity hover:bg-[var(--hover-bg)] group-hover:opacity-100 group-focus-within:opacity-100"
                style={{ color: "var(--text-muted)" }}
                title="放弃目录更改"
                aria-label="放弃目录更改"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </GitPanelTooltip>
          ) : null}
          <span className="w-4 shrink-0" />
        </div>
        {isExpanded
          ? node.children.map((child) =>
              renderTreeNode(child, variant, depth + 1),
            )
          : null}
      </div>
    );
  };

  const renderFileSection = (
    title: string,
    files: string[],
    variant: GitChangeSection,
  ) => {
    if (files.length === 0) return null;

    const isStagedSection = variant === "staged";
    const isExpanded = expandedSections[variant];
    const sectionActionTitle = isExpanded ? `收起${title}` : `展开${title}`;

    return (
      <section>
        <div
          className="flex h-9 items-center justify-between border-b px-4 text-sm"
          style={{
            backgroundColor:
              "color-mix(in srgb, var(--bg-secondary) 72%, var(--bg-primary))",
            borderColor: "var(--border-color)",
            color: "var(--text-secondary)",
          }}
        >
          <button
            type="button"
            onClick={() => toggleSection(variant)}
            data-theme-control="true"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left"
            style={{ color: "inherit" }}
            aria-label={sectionActionTitle}
          >
            <ChevronDown
              className="h-3.5 w-3.5 shrink-0 transition-transform"
              style={{
                transform: isExpanded ? "rotate(0deg)" : "rotate(-90deg)",
              }}
            />
            <span className="truncate font-medium">{title}</span>
            <span
              className="min-w-5 rounded-full px-1.5 py-0.5 text-center text-[11px] leading-4"
              style={{
                backgroundColor: "var(--bg-tertiary)",
                color: "var(--text-muted)",
              }}
            >
              {files.length}
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-1">
            {!isStagedSection && (
              <GitPanelTooltip label="放弃所有更改" side="bottom" align="end">
                <button
                  type="button"
                  onClick={handleDiscardAllChanges}
                  data-theme-control="true"
                  className="rounded p-1 transition-colors hover:bg-[var(--hover-bg)]"
                  style={{ color: "var(--text-muted)" }}
                  aria-label="放弃所有更改"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              </GitPanelTooltip>
            )}
            <GitPanelTooltip
              label={isStagedSection ? "取消暂存所有更改" : "全部暂存"}
              side="bottom"
              align="end"
            >
              <button
                type="button"
                onClick={() =>
                  isStagedSection
                    ? unstageSelectedFiles(files)
                    : stageFiles(files)
                }
                data-theme-control="true"
                className="rounded p-1 transition-colors hover:bg-[var(--hover-bg)]"
                style={{ color: "var(--text-muted)" }}
                aria-label={isStagedSection ? "取消暂存所有更改" : "全部暂存"}
              >
                {isStagedSection ? (
                  <MinusSquare className="h-3.5 w-3.5" />
                ) : (
                  <PlusSquare className="h-3.5 w-3.5" />
                )}
              </button>
            </GitPanelTooltip>
          </div>
        </div>
        {isExpanded
          ? treeView
            ? buildGitFileTree(files).map((node) =>
                renderTreeNode(node, variant),
              )
            : files.map((filePath) =>
                renderFileRow(filePath, filePath, variant),
              )
          : null}
      </section>
    );
  };

  const renderHistoryContent = () => (
    <div
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
      style={{ backgroundColor: "transparent" }}
    >
      <div
        data-git-history-header="true"
        className="sticky top-0 z-10 grid grid-cols-[minmax(0,1fr)_96px_88px] border-b px-4 py-2 text-xs font-medium"
        style={{
          backgroundColor:
            "color-mix(in srgb, var(--bg-secondary) 54%, var(--bg-primary))",
          borderColor: "var(--border-color)",
          color: "var(--text-muted)",
        }}
      >
        <span>提交信息</span>
        <span>时间</span>
        <span>作者</span>
      </div>

      {commitHistory.map((commit) => {
        const selected = selectedCommitHash === commit.hash;

        return (
          <button
            key={commit.hash}
            type="button"
            onClick={() => handleSelectCommit(commit)}
            data-selection-surface="true"
            data-selected={selected ? "true" : undefined}
            aria-pressed={selected}
            className="grid h-9 w-full grid-cols-[minmax(0,1fr)_96px_88px] items-center border-b px-4 text-left text-sm transition-colors"
            style={{
              backgroundColor: selected
                ? "var(--selection-row-selected)"
                : "transparent",
              borderColor: "var(--border-color)",
              color: "var(--text-primary)",
            }}
            title={commit.subject}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate">
                {commit.subject || "(无提交信息)"}
              </span>
              <span
                className="shrink-0 font-mono text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                {commit.shortHash}
              </span>
            </span>
            <span
              className="truncate text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              {formatGitHistoryDate(commit.date)}
            </span>
            <span
              className="truncate text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              {commit.authorName}
            </span>
          </button>
        );
      })}

      {historyLoading && (
        <div
          className="px-4 py-6 text-center text-sm"
          style={{ color: "var(--text-muted)" }}
        >
          加载中...
        </div>
      )}

      {!historyLoading && commitHistory.length === 0 && (
        <div
          className="flex items-center justify-center px-4 py-10 text-sm"
          style={{ color: "var(--text-muted)" }}
        >
          暂无提交记录
        </div>
      )}

      {(selectedCommitDetail || commitDetailLoading || selectedCommitHash) && (
        <div className="px-4 py-3">
          {commitDetailLoading ? (
            <div
              className="py-6 text-center text-sm"
              style={{ color: "var(--text-muted)" }}
            >
              加载提交详情...
            </div>
          ) : selectedCommitDetail ? (
            <div
              data-git-history-detail="true"
              className="border-t"
              style={{
                borderColor: "var(--border-color)",
                backgroundColor: "transparent",
              }}
            >
              <div
                className="border-b px-3 py-3"
                style={{
                  backgroundColor:
                    "color-mix(in srgb, var(--bg-secondary) 52%, var(--bg-primary))",
                  borderColor: "var(--border-color)",
                }}
              >
                <div
                  className="mb-1.5 truncate text-sm font-medium"
                  style={{ color: "var(--text-primary)" }}
                >
                  {selectedCommitDetail.subject || "(无提交信息)"}
                </div>
                <div
                  className="flex flex-wrap gap-x-4 gap-y-1 text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  <span>
                    Commit:{" "}
                    <span
                      className="font-mono"
                      style={{ color: "var(--accent-color)" }}
                    >
                      {selectedCommitDetail.hash}
                    </span>
                  </span>
                  <span>
                    Author: {selectedCommitDetail.authorName} &lt;
                    {selectedCommitDetail.authorEmail}&gt;
                  </span>
                  <span>
                    Date: {formatGitHistoryDate(selectedCommitDetail.date)}
                  </span>
                </div>
              </div>
              <div
                style={{
                  backgroundColor:
                    "color-mix(in srgb, var(--bg-secondary) 24%, var(--bg-primary))",
                }}
              >
                {selectedCommitDetail.files.length > 0 ? (
                  selectedCommitDetail.files.map((file) => {
                    const statusMeta = getCommitFileStatusMeta(file.status);
                    const displayPath = getCommitFileDisplayPath(file);
                    return (
                      <div
                        key={`${file.status}:${file.oldPath || ""}:${file.path}`}
                        onClick={() => handleDiffCommitFile(file)}
                        data-theme-control="true"
                        className="group flex h-8 w-full cursor-pointer items-center border-b px-3 text-left text-sm transition-colors last:border-b-0 hover:bg-[var(--hover-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-color)] focus-visible:ring-inset"
                        style={{ borderColor: "var(--border-color)" }}
                      >
                        <File
                          className="mr-2 h-4 w-4 shrink-0"
                          style={{ color: "var(--text-muted)" }}
                        />
                        <span
                          className="min-w-0 flex-1 truncate"
                          style={{ color: "var(--text-primary)" }}
                          title={displayPath}
                        >
                          {displayPath}
                        </span>
                        <div className="ml-2 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                          <GitPanelTooltip label="查看差异" side="bottom">
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                handleDiffCommitFile(file);
                              }}
                              data-theme-control="true"
                              className="rounded p-1 transition-colors hover:bg-[var(--active-bg)]"
                              style={{ color: "var(--text-muted)" }}
                              aria-label="查看差异"
                            >
                              <GitCompare className="h-3.5 w-3.5" />
                            </button>
                          </GitPanelTooltip>
                          {file.status !== "D" ? (
                            <GitPanelTooltip label="打开文件" side="bottom">
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  handleOpenFile(file.path);
                                }}
                                data-theme-control="true"
                                className="rounded p-1 transition-colors hover:bg-[var(--active-bg)]"
                                style={{ color: "var(--text-muted)" }}
                                aria-label={`打开 ${file.path}`}
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </button>
                            </GitPanelTooltip>
                          ) : null}
                        </div>
                        <span
                          className="ml-3 font-mono text-xs"
                          style={{ color: "#73c991" }}
                        >
                          +{file.additions}
                        </span>
                        <span
                          className="ml-2 font-mono text-xs"
                          style={{ color: "#f85149" }}
                        >
                          -{file.deletions}
                        </span>
                        <span
                          className="ml-3 w-4 shrink-0 text-center text-xs font-semibold"
                          style={{ color: statusMeta.color }}
                          title={statusMeta.title}
                        >
                          {statusMeta.label}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div
                    className="px-3 py-6 text-center text-sm"
                    style={{ color: "var(--text-muted)" }}
                  >
                    此提交没有文件变更
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );

  if (!isOpen) return null;

  if (isGitRepo === false) {
    return createPortal(
      <div
        className="fixed inset-0 z-50 flex items-center justify-center"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.5)" }}
        onClick={onClose}
      >
        <div
          data-git-dialog="not-repository"
          role="dialog"
          aria-modal="true"
          aria-labelledby="git-not-repository-title"
          className="max-h-[calc(100vh-32px)] w-[calc(100vw-32px)] max-w-[400px] overflow-auto rounded-xl shadow-2xl"
          style={{ backgroundColor: "var(--bg-secondary)" }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="flex items-center justify-between p-4"
            style={{ borderBottom: "1px solid var(--border-color)" }}
          >
            <div className="flex items-center gap-2">
              <GitBranchIcon
                className="h-5 w-5"
                style={{ color: "var(--text-muted)" }}
              />
              <span
                id="git-not-repository-title"
                className="font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                Git 信息
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              data-theme-control="true"
              className="rounded-lg p-1"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="p-6 text-center">
            <GitBranchIcon
              className="h-12 w-12 mx-auto mb-4"
              style={{ color: "var(--text-muted)" }}
            />
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              当前目录不是 Git 仓库
            </p>
            <p className="text-xs mt-2" style={{ color: "var(--text-muted)" }}>
              请先初始化 Git 仓库或克隆一个仓库
            </p>
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backgroundColor: "rgba(0, 0, 0, 0.5)" }}
      onClick={onClose}
    >
      <div
        ref={contentRef}
        data-git-dialog="main"
        role="dialog"
        aria-modal="true"
        aria-labelledby="git-panel-title"
        className="fixed left-1/2 top-1/2 flex h-[min(82vh,calc(100vh-32px))] max-h-none w-[min(680px,calc(100vw-32px))] max-w-none -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border shadow-2xl"
        style={{
          backgroundColor:
            "color-mix(in srgb, var(--bg-tertiary) 56%, var(--bg-primary))",
          borderColor:
            "color-mix(in srgb, var(--border-color) 84%, var(--text-muted))",
          boxShadow: "0 8px 8px rgb(0 0 0 / 38%)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {activeFooterOperation ? (
          <div
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/20"
            role="status"
            aria-label="Git 操作进行中"
            aria-live="polite"
          >
            <Loader2
              className="h-7 w-7 animate-spin"
              style={{ color: "var(--accent-color)" }}
            />
            {operationPhase ? (
              <span className="sr-only">
                {GIT_OPERATION_LABELS[operationPhase]}
              </span>
            ) : null}
          </div>
        ) : null}
        {/* 头部 */}
        <div
          data-dialog-drag-handle
          {...dragHandleProps}
          className="flex h-14 shrink-0 select-none items-center justify-between px-5"
          style={{ borderBottom: "1px solid var(--border-color)" }}
        >
          <div className="flex items-center gap-2.5">
            <GitBranchIcon
              className="h-[18px] w-[18px]"
              style={{ color: "var(--text-muted)" }}
            />
            <span
              className="text-sm font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              <span id="git-panel-title">Git 操作</span>
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            onPointerDown={(event) => event.stopPropagation()}
            data-theme-control="true"
            className="flex h-8 w-8 items-center justify-center rounded-md outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-color)]"
            style={{ color: "var(--text-muted)" }}
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 消息提示 */}
        {message && (
          <div
            className="mx-5 mt-3 flex items-center gap-2 rounded-md px-3 py-2 text-sm"
            style={{
              backgroundColor:
                message.type === "success"
                  ? "rgba(34, 197, 94, 0.15)"
                  : "rgba(239, 68, 68, 0.15)",
              color: message.type === "success" ? "#22c55e" : "#ef4444",
            }}
          >
            {message.type === "success" ? (
              <Check className="h-4 w-4" />
            ) : (
              <X className="h-4 w-4" />
            )}
            {message.text}
          </div>
        )}

        {/* 固定区域：分支管理与提交信息 */}
        <div
          className={`relative shrink-0 ${
            activeTab === "changes" ? "px-5 py-4" : "h-11 px-5"
          }`}
          style={{ borderBottom: "1px solid var(--border-color)" }}
        >
          {/* 分支管理 */}
          <div
            ref={branchMenuRef}
            className={`absolute right-5 z-20 max-w-[55%] ${
              activeTab === "changes" ? "top-4" : "top-1.5"
            }`}
          >
            <div className="flex items-center">
              <button
                type="button"
                onClick={() => {
                  setShowBranchList(!showBranchList);
                  setRenamingBranchName("");
                  setBranchNameDraft("");
                }}
                data-theme-control="true"
                className="flex h-8 max-w-full items-center gap-2 rounded-md px-2 text-sm"
                style={{ color: "var(--text-primary)" }}
                disabled={loading}
                title="管理分支"
                aria-label={`管理分支，当前分支 ${currentBranch || "未选择"}`}
              >
                <GitBranchIcon
                  className="h-4 w-4 shrink-0"
                  style={{ color: "var(--text-muted)" }}
                />
                <span className="min-w-0 truncate text-left">
                  {currentBranch || "未选择"}
                </span>
                {showBranchList ? (
                  <ChevronUp
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  />
                ) : (
                  <ChevronDown
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  />
                )}
              </button>
            </div>

            {/* 分支列表下拉 */}
            {showBranchList && (
              <div
                data-branch-menu="true"
                aria-label="分支列表"
                className="git-branch-menu absolute right-0 top-10 z-20 max-h-72 w-[min(320px,calc(100vw-72px))] overflow-y-auto rounded-lg p-1"
                style={{
                  backgroundColor: "var(--dropdown-background)",
                  border: "1px solid var(--dropdown-border)",
                  boxShadow: "var(--dropdown-shadow)",
                }}
              >
                {branches.map((branch) => {
                  const isRenaming = renamingBranchName === branch.name;

                  return (
                    <div
                      key={branch.name}
                      data-current={branch.current ? "true" : undefined}
                      className="git-branch-row group flex min-h-8 items-center rounded-md px-1"
                    >
                      {isRenaming ? (
                        <div className="flex w-full items-center gap-1.5 px-1 py-1">
                          <input
                            type="text"
                            value={branchNameDraft}
                            onChange={(event) =>
                              setBranchNameDraft(event.target.value)
                            }
                            onFocus={(event) => event.currentTarget.select()}
                            onKeyDown={(event) => {
                              if (isImeCompositionEvent(event)) return;

                              if (event.key === "Enter") {
                                event.preventDefault();
                                void handleRenameBranch();
                              } else if (event.key === "Escape") {
                                setRenamingBranchName("");
                                setBranchNameDraft("");
                              }
                            }}
                            className="git-dialog-field h-7 min-w-0 flex-1 rounded px-2 text-sm outline-none"
                            style={{
                              backgroundColor: "var(--bg-primary)",
                              border: "1px solid var(--border-color)",
                              color: "var(--text-primary)",
                            }}
                            aria-label={`重命名分支 ${branch.name}`}
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => void handleRenameBranch()}
                            data-theme-control="true"
                            className="flex h-7 w-7 items-center justify-center rounded"
                            style={{ color: "var(--text-muted)" }}
                            disabled={
                              loading ||
                              !branchNameDraft.trim() ||
                              branchNameDraft.trim() === branch.name
                            }
                            title="保存分支名称"
                            aria-label="保存分支名称"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingBranchName("");
                              setBranchNameDraft("");
                            }}
                            data-theme-control="true"
                            className="flex h-7 w-7 items-center justify-center rounded"
                            style={{ color: "var(--text-muted)" }}
                            title="取消重命名"
                            aria-label="取消重命名"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleSwitchBranch(branch.name)}
                            data-branch-switch="true"
                            data-selection-surface="true"
                            data-selected={branch.current ? "true" : undefined}
                            className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-sm"
                            style={{ color: "var(--text-primary)" }}
                          >
                            <GitBranchIcon
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: "var(--text-muted)" }}
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {branch.name}
                            </span>
                          </button>
                          <div className="git-branch-row-actions flex w-14 shrink-0 items-center justify-end opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingBranchName(branch.name);
                                setBranchNameDraft(branch.name);
                              }}
                              data-theme-control="true"
                              className="git-branch-row-action flex h-7 w-7 items-center justify-center rounded"
                              style={{ color: "var(--text-muted)" }}
                              disabled={loading}
                              title={`重命名分支 ${branch.name}`}
                              aria-label={`重命名分支 ${branch.name}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            {!branch.current ? (
                              <button
                                type="button"
                                onClick={() => setBranchToDelete(branch.name)}
                                data-theme-control="true"
                                className="git-branch-row-action git-branch-row-delete flex h-7 w-7 items-center justify-center rounded"
                                style={{ color: "var(--text-muted)" }}
                                disabled={loading}
                                title={`删除分支 ${branch.name}`}
                                aria-label={`删除分支 ${branch.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
                <div className="git-branch-menu__create mt-1 border-t px-1 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setShowBranchList(false);
                      setShowCreateBranch(true);
                    }}
                    data-theme-control="true"
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm"
                    style={{ color: "var(--text-secondary)" }}
                    aria-label="创建新分支"
                  >
                    <Plus
                      className="h-3.5 w-3.5"
                      style={{ color: "var(--text-muted)" }}
                    />
                    新分支
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 提交信息 */}
          {activeTab === "changes" ? (
            <div>
              <div className="mb-1.5 flex h-8 items-center">
                <label
                  htmlFor="gitCommitMessage"
                  className="text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  提交信息
                </label>
              </div>
              <textarea
                ref={commitMessageRef}
                id="gitCommitMessage"
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                placeholder="提交信息（留空将自动生成）..."
                rows={1}
                className="git-dialog-field h-10 w-full resize-none overflow-hidden rounded-md px-3 py-2.5 text-sm outline-none"
                style={{
                  backgroundColor: "var(--bg-secondary)",
                  border: "1px solid var(--border-color)",
                  color: "var(--text-primary)",
                }}
              />
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="checkbox"
                  id="includeUntracked"
                  checked={includeUntracked}
                  onChange={(e) => setIncludeUntracked(e.target.checked)}
                  className="h-3.5 w-3.5 cursor-pointer rounded"
                  style={{ accentColor: "var(--accent-color)" }}
                />
                <label
                  htmlFor="includeUntracked"
                  className="cursor-pointer text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  包含未暂存的更改
                </label>
              </div>
            </div>
          ) : null}
        </div>

        {/* 视图切换与文件状态摘要 */}
        <div
          className="flex h-11 shrink-0 items-center justify-between px-5"
          style={{ borderBottom: "1px solid var(--border-color)" }}
        >
          <div className="flex items-center gap-2">
            <span
              className="text-sm font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {activeTab === "history" ? "Git 历史" : "文件状态"}
            </span>
            <div
              className="inline-flex items-center gap-0.5 rounded-lg border border-[var(--border-color)] p-0.5"
              style={{ backgroundColor: "var(--bg-tertiary)" }}
            >
              <GitPanelTooltip
                label="查看文件状态"
                side="bottom"
                suppressOnClick
              >
                <button
                  type="button"
                  onClick={() => handleSwitchTab("changes")}
                  data-selection-surface="true"
                  data-selected={activeTab === "changes" ? "true" : undefined}
                  aria-pressed={activeTab === "changes"}
                  className="flex h-7 w-7 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-color)]"
                  style={{
                    backgroundColor:
                      activeTab === "changes"
                        ? "var(--selection-row-selected)"
                        : "transparent",
                    color: "var(--text-muted)",
                  }}
                  aria-label="查看文件状态"
                >
                  <List className="h-4 w-4" />
                </button>
              </GitPanelTooltip>
              <GitPanelTooltip
                label="查看 Git 历史"
                side="bottom"
                suppressOnClick
              >
                <button
                  type="button"
                  onClick={() => handleSwitchTab("history")}
                  data-selection-surface="true"
                  data-selected={activeTab === "history" ? "true" : undefined}
                  aria-pressed={activeTab === "history"}
                  className="flex h-7 w-7 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-color)]"
                  style={{
                    backgroundColor:
                      activeTab === "history"
                        ? "var(--selection-row-selected)"
                        : "transparent",
                    color: "var(--text-muted)",
                  }}
                  aria-label="查看 Git 历史"
                >
                  <GitCommit className="h-4 w-4" />
                </button>
              </GitPanelTooltip>
            </div>
          </div>
          {activeTab === "changes" ? (
            <div className="flex items-center gap-3 text-xs">
              <div className="flex items-center gap-2">
                {modifiedCount > 0 && (
                  <span style={{ color: "#3794ff" }}>M {modifiedCount}</span>
                )}
                {addedCount > 0 && (
                  <span style={{ color: "#73c991" }}>A {addedCount}</span>
                )}
                {deletedCount > 0 && (
                  <span style={{ color: "#f85149" }}>D {deletedCount}</span>
                )}
              </div>
              <GitPanelTooltip
                label={treeView ? "切换为列表视图" : "切换为树形视图"}
                side="bottom"
                align="end"
              >
                <button
                  type="button"
                  onClick={() => setTreeView(!treeView)}
                  data-theme-control="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md"
                  style={{ color: "var(--text-muted)" }}
                  title={treeView ? "切换为列表视图" : "切换为树形视图"}
                  aria-label={treeView ? "切换为列表视图" : "切换为树形视图"}
                >
                  {treeView ? (
                    <List className="h-3.5 w-3.5" />
                  ) : (
                    <FolderTree className="h-3.5 w-3.5" />
                  )}
                </button>
              </GitPanelTooltip>
            </div>
          ) : (
            <div className="flex items-center gap-1 text-xs">
              {historyHasMore && commitHistory.length > 0 ? (
                <GitPanelTooltip label="加载更多历史" side="bottom" align="end">
                  <button
                    type="button"
                    onClick={() => loadCommitHistory("append")}
                    disabled={historyLoading}
                    data-theme-control="true"
                    className="flex h-8 w-8 items-center justify-center rounded-md disabled:opacity-50"
                    style={{ color: "var(--text-muted)" }}
                    title="加载更多历史"
                    aria-label="加载更多历史"
                  >
                    <PlusSquare className="h-3.5 w-3.5" />
                  </button>
                </GitPanelTooltip>
              ) : null}
            </div>
          )}
        </div>

        {/* 文件列表 - 可滚动区域 */}
        {activeTab === "changes" && isInitialGitInfoLoading && (
          <div
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 py-6"
            role="status"
            aria-label="加载中"
            style={{ color: "var(--text-muted)" }}
          >
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        )}

        {activeTab === "changes" &&
          !isInitialGitInfoLoading &&
          allFiles.length > 0 && (
            <div
              className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
              style={{ backgroundColor: "transparent" }}
            >
              {renderFileSection("已暂存的更改", stagedFilePaths, "staged")}
              {renderFileSection("更改", unstagedFilePaths, "unstaged")}
              {isRefreshingGitStatus ? (
                <div
                  className="absolute inset-0 z-10 flex items-center justify-center bg-black/10"
                  role="status"
                  aria-label="正在刷新文件状态"
                >
                  <Loader2
                    className="h-5 w-5 animate-spin"
                    style={{ color: "var(--accent-color)" }}
                  />
                </div>
              ) : null}
            </div>
          )}

        {/* 无更改提示 */}
        {activeTab === "changes" &&
          !isInitialGitInfoLoading &&
          allFiles.length === 0 && (
            <div
              className="flex min-h-0 flex-1 items-center justify-center py-6"
              style={{ color: "var(--text-muted)" }}
            >
              <div className="text-center">
                <GitCommit className="h-8 w-8 mx-auto mb-2 opacity-50" />
                <p className="text-sm">无更改</p>
              </div>
            </div>
          )}

        {activeTab === "history" && renderHistoryContent()}

        {/* 底部按钮 */}
        {activeTab === "changes" && (
          <div
            data-dialog-footer="true"
            className="dialog-footer-surface flex shrink-0 items-center justify-between px-5 py-3"
            style={{
              backgroundColor: "transparent",
              borderTop:
                "1px solid color-mix(in srgb, var(--border-color) 82%, transparent)",
            }}
          >
            <div className="flex items-center gap-2">
              <Button
                onClick={handlePull}
                disabled={loading}
                className="gap-1.5"
                title="从远程拉取"
                aria-busy={activeFooterOperation === "pull"}
              >
                {activeFooterOperation === "pull" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                拉取
              </Button>
              <Button
                onClick={handlePush}
                disabled={!canPush}
                className="gap-1.5"
                title={canPush ? "推送到远程" : "没有可推送的提交"}
                aria-busy={activeFooterOperation === "push"}
              >
                {activeFooterOperation === "push" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                推送
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Button
                onClick={() => handleCommit(false)}
                disabled={!canCommit}
                variant="secondary"
                className="gap-1.5 px-4"
                aria-busy={activeFooterOperation === "commit"}
              >
                {activeFooterOperation === "commit" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <GitCommit className="h-4 w-4" />
                )}
                提交
              </Button>
              <Button
                onClick={() => handleCommit(true)}
                disabled={!canCommit}
                className="gap-1.5 px-4"
                aria-busy={activeFooterOperation === "commit-and-push"}
              >
                {activeFooterOperation === "commit-and-push" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                提交并推送
              </Button>
            </div>
          </div>
        )}
        <DialogResizeHandles resizeHandleProps={resizeHandleProps} />
      </div>

      <CreateBranchDialog
        open={showCreateBranch}
        branchName={newBranchName}
        loading={loading}
        onBranchNameChange={setNewBranchName}
        onOpenChange={handleCreateBranchDialogOpenChange}
        onConfirm={() => void handleCreateBranch()}
      />

      {/* 确认放弃更改弹窗 */}
      <ConfirmDialog
        open={confirmDialog.open}
        onOpenChange={(open) =>
          setConfirmDialog({ open, filePath: confirmDialog.filePath })
        }
        title="确认放弃更改"
        description={
          confirmDialog.filePath === DISCARD_ALL_CHANGES
            ? "确定要放弃所有未暂存的更改吗？"
            : `确定要放弃 ${
                confirmDialog.filePath.endsWith("/*")
                  ? `目录 "${confirmDialog.filePath.slice(0, -2)}" 下的未暂存更改`
                  : `"${confirmDialog.filePath}" 的工作区更改`
              } 吗？`
        }
        variant="warning"
        confirmText="确定"
        onConfirm={confirmDiscardChanges}
      />

      <ConfirmDialog
        open={Boolean(branchToDelete)}
        onOpenChange={(open) => {
          if (!open) setBranchToDelete("");
        }}
        title="删除分支"
        description={`确定删除本地分支 “${branchToDelete}” 吗？`}
        variant="danger"
        confirmText="删除"
        onConfirm={handleDeleteBranch}
      />
    </div>,
    document.body,
  );
}
