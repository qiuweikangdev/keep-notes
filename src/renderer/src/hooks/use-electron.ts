import { useCallback } from "react";
import { showAppToast } from "@/lib/app-toast";
import { isImageFile } from "@shared/image-file";
import { useImagePreviewStore } from "@/features/image-preview/store/image-preview.store";
import { CodeResult } from "@/types";
import type {
  TreeNode,
  GitConfig,
  GitCommitOptions,
  GitCommitFileStatus,
  GitFileContentSource,
} from "@/types";
import type { ReminderInput, WorkspaceChangeBatch } from "@shared/types";
import { useTreeStore } from "@/store/tree.store";
import { useEditorStore } from "@/store/editor.store";
import { useUserStore } from "@/store/user.store";
import {
  backgroundEditorSaveCoordinator,
  editorSaveCoordinator,
  fileOpenController,
  flushEditorChange,
  richDocumentSessionManager,
} from "@/features/editor/lib/editor-runtime";
import { discardEditorFiles } from "@/features/editor/lib/discard-file-changes";
import { editorNavigationPaintCoordinator } from "@/features/editor/lib/editor-performance";
import { scheduleAfterEditorPaint } from "@/features/editor/lib/editor-large-document";
import { selectFileOpenTabId } from "@/features/editor/lib/editor-tab-opening";
import { normalizeRichDocumentPath } from "@/features/editor/lib/rich-document-surface-registry";
import { findNodeByKey } from "@/features/file-tree/utils";
import { getDirectoriesToRefresh } from "@/features/file-tree/tree-data";
import { isGitWorkspaceFile } from "@/features/editor/lib/editor-git-actions";
import { notifyGitStatusChange } from "@/features/git/lib/git-status-change";
import { detectGitRepo } from "@/features/git/lib/detect-git-repo";
import {
  selectAddRecentFolder,
  selectIncrementReloadKey,
  selectSetContent,
  selectSetFilePath,
  selectSetWorkspaceTree,
} from "./electron-store-selectors";

let watchedWorkspacePath: string | null = null;
let unsubscribeWorkspaceChanged: (() => void) | null = null;
let workspaceRefreshInFlight = false;
let pendingWorkspaceChangeBatch: WorkspaceChangeBatch | null = null;
const directoryLoadPromises = new Map<string, Promise<boolean>>();
let fullTreeLoad: { rootPath: string; promise: Promise<boolean> } | undefined;

async function prepareEditorForWorkspaceSwitch(): Promise<boolean> {
  const state = useEditorStore.getState();
  const tabs = state.panelGroups.flatMap((group) =>
    group.tabs.map((tab) => ({ groupId: group.id, tab })),
  );
  const hasDirtyUntitledTab = tabs.some(
    ({ tab }) => tab.filePath === null && tab.isDirty,
  );

  if (
    hasDirtyUntitledTab &&
    !window.confirm(
      "当前有未保存的未命名文档，切换工作区将放弃这些内容。继续吗？",
    )
  ) {
    return false;
  }

  try {
    // 切换工作区前先排空可写入文件，避免清理标签页时遗失最后一段编辑。
    for (const { groupId, tab } of tabs) {
      if (!tab.filePath) continue;
      await flushEditorChange(groupId, tab.id);
      if (!(await editorSaveCoordinator.flush(tab.filePath))) return false;
    }

    // 大文档切换可能由后台协调器托管序列化，必须确认这些任务也已落盘。
    if (
      (await backgroundEditorSaveCoordinator.getNextCloseSnapshot()) !== null
    ) {
      return false;
    }
  } catch (error) {
    console.error("Failed to prepare editor for workspace switch:", error);
    return false;
  }

  // 工作区是标签页路径的边界；切换成功后不再展示旧工作区的标签页。
  for (const { groupId, tab } of tabs) {
    useEditorStore.getState().removeTab(groupId, tab.id);
  }
  return true;
}

function mergeWorkspaceChangeBatches(
  current: WorkspaceChangeBatch | null,
  incoming: WorkspaceChangeBatch,
): WorkspaceChangeBatch {
  if (!current || current.rootPath !== incoming.rootPath) return incoming;

  const eventsByPath = new Map(
    current.events.map((event) => [event.path, event]),
  );
  for (const event of incoming.events) {
    const previous = eventsByPath.get(event.path);
    eventsByPath.set(event.path, {
      ...event,
      eventType: previous?.eventType === "rename" ? "rename" : event.eventType,
    });
  }

  return {
    rootPath: incoming.rootPath,
    events: [...eventsByPath.values()],
    hasUnknownPath: current.hasUnknownPath || incoming.hasUnknownPath,
  };
}

async function loadDirectoryChildren(
  directoryPath: string,
  force = false,
): Promise<boolean> {
  const state = useTreeStore.getState();
  const rootPath = state.treeRoot?.key;
  if (!rootPath) return false;

  if (!force && directoryPath !== rootPath) {
    const directoryNode = findNodeByKey(state.treeData, directoryPath);
    if (directoryNode?.isLoaded) return true;
  }

  const requestKey = `${rootPath}\u0000${directoryPath}`;
  const existingRequest = directoryLoadPromises.get(requestKey);
  if (existingRequest) return existingRequest;

  const request = (async () => {
    let loadingTimer: ReturnType<typeof setTimeout> | undefined;
    if (directoryPath !== rootPath) {
      loadingTimer = setTimeout(() => {
        if (useTreeStore.getState().treeRoot?.key === rootPath) {
          useTreeStore.getState().setDirectoryLoading(directoryPath, true);
        }
      }, 120);
    }

    try {
      const result = await window.electronAPI.readDirectory(directoryPath);
      const latestState = useTreeStore.getState();
      if (
        result.code !== CodeResult.Success ||
        !result.data ||
        latestState.treeRoot?.key !== rootPath
      ) {
        return false;
      }

      latestState.replaceDirectoryChildren(directoryPath, result.data.children);
      return true;
    } catch (error) {
      console.error("Failed to load directory:", error);
      return false;
    } finally {
      if (loadingTimer) clearTimeout(loadingTimer);
      if (useTreeStore.getState().treeRoot?.key === rootPath) {
        useTreeStore.getState().setDirectoryLoading(directoryPath, false);
      }
    }
  })();

  directoryLoadPromises.set(requestKey, request);
  try {
    return await request;
  } finally {
    if (directoryLoadPromises.get(requestKey) === request) {
      directoryLoadPromises.delete(requestKey);
    }
  }
}

async function ensureFullWorkspaceTree(): Promise<boolean> {
  const state = useTreeStore.getState();
  const rootPath = state.treeRoot?.key;
  if (!rootPath) return false;
  if (state.isTreeFullyLoaded && state.fullTreeData) {
    return true;
  }
  if (fullTreeLoad?.rootPath === rootPath) return fullTreeLoad.promise;

  const promise = (async () => {
    try {
      const result = await window.electronAPI.generateFullTree(rootPath);
      const latestState = useTreeStore.getState();
      if (
        result.code !== CodeResult.Success ||
        !result.data ||
        latestState.treeRoot?.key !== rootPath
      ) {
        return false;
      }

      // 完整目录只服务于搜索，不能替换正在显示的浅层文件树，否则虚拟列表会出现空帧。
      latestState.setFullTreeData(result.data.treeData);
      latestState.setTreeFullyLoaded(true);
      return true;
    } catch (error) {
      console.error("Failed to load complete workspace tree:", error);
      return false;
    }
  })();

  fullTreeLoad = { rootPath, promise };
  try {
    return await promise;
  } finally {
    if (fullTreeLoad?.promise === promise) fullTreeLoad = undefined;
  }
}

async function refreshDirectories(rootPath: string, directoryPaths: string[]) {
  let nextIndex = 0;
  const workerCount = Math.min(8, directoryPaths.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < directoryPaths.length) {
        if (useTreeStore.getState().treeRoot?.key !== rootPath) return;
        const directoryPath = directoryPaths[nextIndex++];
        await loadDirectoryChildren(directoryPath, true);
      }
    }),
  );
}

async function refreshWorkspaceTree(
  changeBatch: WorkspaceChangeBatch,
): Promise<void> {
  if (workspaceRefreshInFlight) {
    pendingWorkspaceChangeBatch = mergeWorkspaceChangeBatches(
      pendingWorkspaceChangeBatch,
      changeBatch,
    );
    return;
  }

  workspaceRefreshInFlight = true;
  try {
    const currentRoot = useTreeStore.getState().treeRoot;
    if (currentRoot?.key !== changeBatch.rootPath) return;

    const state = useTreeStore.getState();
    const hasStructuralChange =
      changeBatch.hasUnknownPath ||
      changeBatch.events.some((event) => event.eventType === "rename");
    if (hasStructuralChange) state.setTreeFullyLoaded(false);

    const directoryPaths = getDirectoriesToRefresh(changeBatch, state.treeData);
    await refreshDirectories(changeBatch.rootPath, directoryPaths);
  } finally {
    workspaceRefreshInFlight = false;
    const pendingBatch = pendingWorkspaceChangeBatch;
    pendingWorkspaceChangeBatch = null;
    if (
      pendingBatch &&
      useTreeStore.getState().treeRoot?.key === pendingBatch.rootPath
    ) {
      void refreshWorkspaceTree(pendingBatch);
    }
  }
}

// Git 刷新只作用于当前工作区，旧请求不得通过 loadTree 重新打开已经离开的仓库。
async function refreshCurrentWorkspace(rootPath: string, files?: string[]) {
  if (useTreeStore.getState().treeRoot?.key !== rootPath) return;
  await refreshWorkspaceTree({
    rootPath,
    hasUnknownPath: files === undefined,
    events: files?.map((path) => ({ path, eventType: "rename" })) ?? [],
  });
}

function ensureWorkspaceChangeSubscription(): void {
  if (unsubscribeWorkspaceChanged) return;

  unsubscribeWorkspaceChanged = window.electronAPI.onWorkspaceChanged(
    (changeBatch) => {
      // 文件内容变化不必重建目录，但需要通知已打开的 Git 面板。每批最多通知一次。
      const { rootPath, events } = changeBatch;
      if (
        useTreeStore.getState().treeRoot?.key === rootPath &&
        events.some(({ path }) => isGitWorkspaceFile(rootPath, path))
      ) {
        notifyGitStatusChange(rootPath);
      }
      void refreshWorkspaceTree(changeBatch);
    },
  );
}

async function startWorkspaceWatch(rootPath: string): Promise<void> {
  ensureWorkspaceChangeSubscription();

  if (watchedWorkspacePath === rootPath) return;
  if (watchedWorkspacePath) {
    await window.electronAPI.unwatchWorkspace(watchedWorkspacePath);
  }

  watchedWorkspacePath = rootPath;
  await window.electronAPI.watchWorkspace(rootPath);
}

export function useElectron() {
  // 公共 hook 只订阅稳定 action，避免调用方随完整 store 的每次变化重渲染。
  const setWorkspaceTree = useTreeStore(selectSetWorkspaceTree);
  const addRecentFolder = useTreeStore(selectAddRecentFolder);
  const setContent = useEditorStore(selectSetContent);
  const setFilePath = useEditorStore(selectSetFilePath);
  const incrementReloadKey = useEditorStore(selectIncrementReloadKey);
  const recordRecentOpenedFile = useEditorStore(
    (state) => state.recordRecentOpenedFile,
  );
  const githubInfo = useUserStore((state) => state.githubInfo);

  const loadDirectory = useCallback((directoryPath: string, force = false) => {
    return loadDirectoryChildren(directoryPath, force);
  }, []);

  const ensureFullTreeLoaded = useCallback(() => {
    return ensureFullWorkspaceTree();
  }, []);

  const openFolder = useCallback(async () => {
    const result = await window.electronAPI.openDialog();
    if (result.code === CodeResult.Success && result.data) {
      const currentRootPath = useTreeStore.getState().treeRoot?.key;
      if (
        currentRootPath &&
        normalizeRichDocumentPath(currentRootPath) !==
          normalizeRichDocumentPath(result.data.treeRoot.key) &&
        !(await prepareEditorForWorkspaceSwitch())
      ) {
        return null;
      }
      setWorkspaceTree(result.data.treeData, result.data.treeRoot);
      // 记录到最近使用的目录
      addRecentFolder({
        title: result.data.treeRoot.title,
        path: result.data.treeRoot.key,
      });
      await startWorkspaceWatch(result.data.treeRoot.key);
      return result.data.selectedPath;
    }
    return null;
  }, [setWorkspaceTree, addRecentFolder]);

  const loadTree = useCallback(
    async (path: string) => {
      const result = await window.electronAPI.generateTree(path);
      if (result.code === CodeResult.Success && result.data) {
        const currentRootPath = useTreeStore.getState().treeRoot?.key;
        if (
          currentRootPath &&
          normalizeRichDocumentPath(currentRootPath) !==
            normalizeRichDocumentPath(result.data.treeRoot.key) &&
          !(await prepareEditorForWorkspaceSwitch())
        ) {
          return;
        }
        setWorkspaceTree(result.data.treeData, result.data.treeRoot);
        // 记录到最近使用的目录
        addRecentFolder({
          title: result.data.treeRoot.title,
          path: result.data.treeRoot.key,
        });
        await startWorkspaceWatch(result.data.treeRoot.key);
      }
    },
    [setWorkspaceTree, addRecentFolder],
  );

  const openFile = useCallback(
    async (
      filePath: string,
      targetGroupId?: string,
      options: { openInNewTab?: boolean } = {},
    ) => {
      if (isImageFile(filePath)) {
        // 图片预览独立于编辑器标签，避免读取图片时覆盖未保存的草稿。
        useTreeStore.getState().setSelectedKey(filePath);
        useImagePreviewStore.getState().open(filePath);
        return;
      }
      let state = useEditorStore.getState();
      let targetGroup = targetGroupId
        ? state.panelGroups.find((group) => group.id === targetGroupId)
        : state.panelGroups.find((group) => group.id === state.activeGroupId);
      let createdInitialTab = false;

      if (targetGroup && targetGroup.tabs.length === 0) {
        state.addTab(targetGroup.id);
        createdInitialTab = true;
        state = useEditorStore.getState();
        targetGroup = state.panelGroups.find(
          (group) => group.id === targetGroup!.id,
        );
      }

      if (targetGroup) {
        let tabId = targetGroup.activeTabId;
        let activeTab = targetGroup.tabs.find((tab) => tab.id === tabId);

        if (
          (activeTab?.filePath === filePath &&
            activeTab.loadStatus === "ready") ||
          activeTab?.pendingFilePath === filePath
        ) {
          state.setActiveTab(targetGroup.id, tabId);
          useTreeStore.getState().setSelectedKey(filePath);
          state.recordRecentOpenedFile(filePath);
          return;
        }

        tabId =
          options.openInNewTab && !createdInitialTab
            ? state.addTab(targetGroup.id)
            : selectFileOpenTabId(targetGroup, state.addTab);
        if (tabId !== targetGroup.activeTabId) {
          state = useEditorStore.getState();
          targetGroup = state.panelGroups.find(
            (group) => group.id === targetGroup!.id,
          );
          activeTab = targetGroup?.tabs.find((tab) => tab.id === tabId);
        }

        if (!targetGroup || !activeTab) return;

        const paintToken =
          import.meta.env.DEV && activeTab.mode === "rich"
            ? editorNavigationPaintCoordinator!.begin("editor:open-to-paint")
            : undefined;
        if (paintToken !== undefined)
          editorNavigationPaintCoordinator!.bindPane(
            paintToken,
            `${targetGroup.id}:${tabId}`,
          );
        let flushPreviousInBackground: (() => void) | null = null;

        // 富文本运行时保留到后台完成序列化，避免文件切换被 Markdown 转换阻塞。
        if (activeTab.filePath) {
          const previousPath = activeTab.filePath;
          const shouldFlushInBackground =
            activeTab.mode === "rich" &&
            richDocumentSessionManager.getRuntime(previousPath) !== null;

          if (shouldFlushInBackground) {
            const releaseBackground =
              richDocumentSessionManager.retainBackground(previousPath, tabId);
            backgroundEditorSaveCoordinator.track({
              path: previousPath,
              baseContent: activeTab.diskContent,
              flush: async () => {
                await richDocumentSessionManager.serializePendingChange(
                  previousPath,
                );
                return editorSaveCoordinator.flush(previousPath);
              },
              getContent: () =>
                editorSaveCoordinator.getPendingContent(previousPath),
              release: releaseBackground,
            });
            flushPreviousInBackground = () => {
              scheduleAfterEditorPaint(() => {
                // 自动保存失败时保留旧会话与待保存身份，关闭窗口或下次重试仍可继续冲刷。
                void backgroundEditorSaveCoordinator
                  .flush(previousPath)
                  .catch(() => undefined);
              });
            };
          } else {
            await flushEditorChange(targetGroup.id, tabId);
            // 源码没有独立的后台保存身份。写入失败时必须保留原标签和关闭保护。
            do {
              if (!(await editorSaveCoordinator.flush(previousPath))) {
                const current = useEditorStore.getState();
                const group = current.panelGroups.find(
                  (item) => item.id === targetGroup?.id,
                );
                if (
                  group?.id === current.activeGroupId &&
                  group.activeTabId === tabId &&
                  group.tabs.find((tab) => tab.id === tabId)?.filePath ===
                    previousPath
                ) {
                  useTreeStore.getState().setSelectedKey(previousPath);
                }
                return;
              }
              // 等待写盘期间还可能输入新内容，复用标签前一起排空。
            } while (editorSaveCoordinator.hasPending(previousPath));
          }
        }

        try {
          state = useEditorStore.getState();
          state.setActiveTab(targetGroup.id, tabId);
          state.beginTabLoad(targetGroup.id, tabId, filePath);
          useTreeStore.getState().setSelectedKey(filePath);

          await fileOpenController.open({
            groupId: targetGroup.id,
            tabId,
            path: filePath,
            canRefreshCachedContent: (cached, fresh) => {
              const store = useEditorStore.getState();
              const group = store.panelGroups.find(
                (item) => item.id === targetGroup!.id,
              );
              const current = group?.tabs.find((item) => item.id === tabId);
              if (
                !group ||
                !current ||
                current.filePath !== filePath ||
                current.pendingFilePath
              )
                return false;
              if (!current.isDirty && current.content === cached) return true;
              // 保留用户正在编辑的标签。若磁盘也有新内容，则在后台另存一份可恢复的源码草稿。
              if (
                fresh !== cached &&
                fresh !== current.content &&
                fresh.trim().length > 0
              ) {
                const draftId = store.addTab(group.id);
                store.setTabMode(group.id, draftId, "source");
                store.setTabTemporaryTitle(group.id, draftId, "磁盘版本");
                store.setTabContent(group.id, draftId, fresh);
                store.setActiveTab(group.id, group.activeTabId);
                store.setActiveGroupId(store.activeGroupId);
                showAppToast(
                  "读取期间文件有变化，已保留当前编辑，并将磁盘版本放入新标签。",
                  "info",
                );
              }
              return false;
            },
            onSuccess: (content) => {
              useEditorStore
                .getState()
                .completeTabLoad(targetGroup!.id, tabId, filePath, content);
            },
            onError: (error) => {
              if (paintToken !== undefined)
                editorNavigationPaintCoordinator!.cancel(paintToken);
              const editorState = useEditorStore.getState();
              const group = editorState.panelGroups.find(
                (item) => item.id === targetGroup!.id,
              );
              const tab = group?.tabs.find((item) => item.id === tabId);
              if (!group || !tab || tab.pendingFilePath !== filePath) return;
              editorState.failTabLoad(
                targetGroup!.id,
                tabId,
                filePath,
                error.message,
              );
              // 后台标签读取失败只更新自身，不能抢走后来选中的文件。
              if (
                editorState.activeGroupId !== group.id ||
                group.activeTabId !== tabId
              )
                return;
              const tree = useTreeStore.getState();
              if (tree.selectedKey === filePath)
                tree.setSelectedKey(tab.filePath);
              // 首次打开失败有独立错误页。复用标签会继续显示旧正文，需要说明切换失败。
              if (tab.filePath) {
                const name = filePath.split(/[\\/]/).pop();
                showAppToast(`无法打开「${name}」，已保留当前文档。`);
              }
            },
          });
        } finally {
          flushPreviousInBackground?.();
        }
      } else {
        const content = await window.electronAPI.readFile(filePath);
        setContent(content);
        setFilePath(filePath);
        incrementReloadKey();
        recordRecentOpenedFile(filePath);
      }
    },
    [setContent, setFilePath, incrementReloadKey, recordRecentOpenedFile],
  );

  const saveFile = useCallback(async (content: string) => {
    const { filePath } = useEditorStore.getState();
    if (filePath) {
      await window.electronAPI.writeFile(filePath, content);
      const root = useTreeStore.getState().treeRoot?.key;
      if (root && isGitWorkspaceFile(root, filePath))
        notifyGitStatusChange(root);
    }
  }, []);

  const createFile = useCallback(
    async (path: string, title: string, treeData: TreeNode[]) => {
      return window.electronAPI.createFile(path, title, treeData);
    },
    [],
  );

  const createFolder = useCallback(
    async (path: string, title: string, treeData: TreeNode[]) => {
      return window.electronAPI.createFolder(path, title, treeData);
    },
    [],
  );

  const renameItem = useCallback(
    async (path: string, title: string, treeData: TreeNode[]) => {
      return window.electronAPI.rename(path, title, treeData);
    },
    [],
  );

  const deleteItem = useCallback(
    async (path: string, title: string, treeData: TreeNode[]) => {
      return window.electronAPI.delete(path, title, treeData);
    },
    [],
  );

  const moveItem = useCallback(
    async (sourcePath: string, targetPath: string, treeData: TreeNode[]) => {
      return window.electronAPI.move(sourcePath, targetPath, treeData);
    },
    [],
  );

  const openInExplorer = useCallback(async (targetPath: string) => {
    return window.electronAPI.openInExplorer(targetPath);
  }, []);

  const copyPath = useCallback(async (targetPath: string) => {
    return window.electronAPI.copyPath(targetPath);
  }, []);

  const openInNewWindow = useCallback(async (targetPath: string) => {
    return window.electronAPI.openInNewWindow(targetPath);
  }, []);

  const listReminders = useCallback(async () => {
    return window.electronAPI.listReminders();
  }, []);

  const createReminder = useCallback(async (input: ReminderInput) => {
    return window.electronAPI.createReminder(input);
  }, []);

  const updateReminder = useCallback(
    async (id: string, input: Partial<ReminderInput>) => {
      return window.electronAPI.updateReminder(id, input);
    },
    [],
  );

  const deleteReminder = useCallback(async (id: string) => {
    return window.electronAPI.deleteReminder(id);
  }, []);

  const completeReminder = useCallback(async (id: string) => {
    return window.electronAPI.completeReminder(id);
  }, []);

  const onRemindersChanged = useCallback(
    (callback: Parameters<typeof window.electronAPI.onRemindersChanged>[0]) => {
      return window.electronAPI.onRemindersChanged(callback);
    },
    [],
  );

  // 原有的 Git 下载和上传方法
  const gitDownload = useCallback(async () => {
    const config: GitConfig = {
      username: githubInfo.username,
      email: githubInfo.email,
      localPath: githubInfo.localPath,
      repoUrl: githubInfo.repoUrl,
    };
    return window.gitAPI.download(config);
  }, [githubInfo]);

  const gitUpload = useCallback(async () => {
    const config: GitConfig = {
      username: githubInfo.username,
      email: githubInfo.email,
      localPath: githubInfo.localPath,
      repoUrl: githubInfo.repoUrl,
    };
    return window.gitAPI.upload(config);
  }, [githubInfo]);

  // 新增的 Git 操作方法

  // 获取当前分支
  const getCurrentBranch = useCallback(async (dirPath: string) => {
    return window.gitAPI.getCurrentBranch(dirPath);
  }, []);

  // 获取所有分支
  const getBranches = useCallback(async (dirPath: string) => {
    return window.gitAPI.getBranches(dirPath);
  }, []);

  // 切换分支
  const switchBranch = useCallback(
    async (dirPath: string, branchName: string) => {
      return window.gitAPI.switchBranch(dirPath, branchName);
    },
    [],
  );

  // 创建新分支
  const createBranch = useCallback(
    async (dirPath: string, branchName: string) => {
      return window.gitAPI.createBranch(dirPath, branchName);
    },
    [],
  );

  // 重命名本地分支
  const renameBranch = useCallback(
    async (dirPath: string, branchName: string, nextBranchName: string) => {
      return window.gitAPI.renameBranch(dirPath, branchName, nextBranchName);
    },
    [],
  );

  // 删除本地分支
  const deleteBranch = useCallback(
    async (dirPath: string, branchName: string) => {
      return window.gitAPI.deleteBranch(dirPath, branchName);
    },
    [],
  );

  // 获取 Git 状态
  const getGitStatus = useCallback(async (dirPath: string) => {
    return window.gitAPI.getStatus(dirPath);
  }, []);

  // 添加文件到暂存区
  const addFilesToStaging = useCallback(
    async (dirPath: string, files: string[]) => {
      return window.gitAPI.addFiles(dirPath, files);
    },
    [],
  );

  // 取消文件暂存
  const unstageFiles = useCallback(async (dirPath: string, files: string[]) => {
    return window.gitAPI.unstageFiles(dirPath, files);
  }, []);

  // 提交更改
  const commitChanges = useCallback(
    async (dirPath: string, options: GitCommitOptions) => {
      return window.gitAPI.commit(dirPath, options);
    },
    [],
  );

  // 推送到远程
  const pushToRemote = useCallback(async (dirPath: string) => {
    return window.gitAPI.push(dirPath);
  }, []);

  // 从远程拉取
  const pullFromRemote = useCallback(async (dirPath: string) => {
    return window.gitAPI.pull(dirPath);
  }, []);

  // 获取文件差异
  const getFileDiff = useCallback(async (dirPath: string, filePath: string) => {
    return window.gitAPI.getFileDiff(dirPath, filePath);
  }, []);

  // 获取文件在 HEAD 或暂存区中的内容
  const getFileHeadContent = useCallback(
    async (
      dirPath: string,
      filePath: string,
      source: GitFileContentSource = "HEAD",
    ) => {
      return window.gitAPI.getFileHeadContent(dirPath, filePath, source);
    },
    [],
  );

  const discardWorkingTreeFiles = useCallback(
    async (dirPath: string, files: string[]) => {
      const result = await discardEditorFiles(dirPath, files);
      if (result.data) {
        const { restored, deleted } = result.data;
        await refreshCurrentWorkspace(
          dirPath,
          [...restored, ...deleted].map((file) => dirPath + "/" + file),
        );
      }
      return result;
    },
    [],
  );

  // 放弃更改
  const discardChanges = useCallback(
    async (dirPath: string, filePath: string) => {
      return window.gitAPI.discardChanges(dirPath, filePath);
    },
    [],
  );

  // 打开文件
  const openGitFile = useCallback(async (dirPath: string, filePath: string) => {
    return window.gitAPI.openFile(dirPath, filePath);
  }, []);

  // 获取提交历史
  const getCommitHistory = useCallback(
    async (dirPath: string, skip?: number, limit?: number) => {
      return window.gitAPI.getCommitHistory(dirPath, skip, limit);
    },
    [],
  );

  // 获取提交详情
  const getCommitDetail = useCallback(async (dirPath: string, hash: string) => {
    return window.gitAPI.getCommitDetail(dirPath, hash);
  }, []);

  // 获取提交文件内容
  const getCommitFileContent = useCallback(
    async (
      dirPath: string,
      hash: string,
      filePath: string,
      status: GitCommitFileStatus,
      oldPath?: string,
    ) => {
      return window.gitAPI.getCommitFileContent(
        dirPath,
        hash,
        filePath,
        status,
        oldPath,
      );
    },
    [],
  );

  return {
    openFolder,
    loadTree,
    refreshCurrentWorkspace,
    loadDirectory,
    ensureFullTreeLoaded,
    openFile,
    saveFile,
    createFile,
    createFolder,
    renameItem,
    deleteItem,
    moveItem,
    openInExplorer,
    copyPath,
    openInNewWindow,
    listReminders,
    createReminder,
    updateReminder,
    deleteReminder,
    completeReminder,
    onRemindersChanged,
    gitDownload,
    gitUpload,
    // 新增的 Git 操作方法
    detectGitRepo,
    getCurrentBranch,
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
    getFileDiff,
    getFileHeadContent,
    discardChanges,
    discardWorkingTreeFiles,
    openGitFile,
    getCommitHistory,
    getCommitDetail,
    getCommitFileContent,
  };
}
