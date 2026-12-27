import type {
  ApiResponse,
  DocumentWriteResult,
  GitConfig,
  TreeInfo,
  TreeNode,
  GitStatus,
  GitDiscardResult,
  GitBranch,
  GitCommitOptions,
  GitOperationResponse,
  GitCommitDetail,
  GitCommitFileContent,
  GitCommitFileStatus,
  GitCommitLogItem,
  GitFileContentSource,
  GitFileContentResponse,
  GitDetectResult,
  WindowOpenTarget,
  AppInfo,
  AppUpdateState,
  ExternalOpenApp,
  ExternalOpenAppId,
  Reminder,
  ReminderEditorRequest,
  ReminderInput,
  SaveImageAttachmentInput,
  SaveImageAttachmentResult,
  QuickEditorWindowContent,
  QuickEditorSaveResult,
  ShortcutRegistrationResult,
  NotificationChannelType,
  NotificationConfig,
  ExportConfig,
  ExportFileResult,
  WorkspaceChangeBatch,
  ThemeName,
  UntitledCloseAction,
  WindowBounds,
} from "@shared/types";

export interface ElectronAPI {
  getAppInfo: () => Promise<AppInfo>;
  getUpdateState: () => Promise<AppUpdateState>;
  checkForUpdates: () => Promise<AppUpdateState>;
  downloadUpdate: () => Promise<AppUpdateState>;
  cancelUpdate: () => Promise<AppUpdateState>;
  installUpdate: () => Promise<void>;
  openRepository: () => Promise<boolean>;
  onUpdateState: (callback: (state: AppUpdateState) => void) => () => void;
  minimizeWindow: () => void;
  maximizeWindow: () => void;
  closeWindow: () => void;
  // 获取窗口边界（用于 JS 拖拽）
  getWindowBounds: () => Promise<WindowBounds>;
  // 移动窗口
  moveWindow: (bounds: WindowBounds) => void;
  // 判断窗口是否最大化
  isWindowMaximized: () => Promise<boolean>;
  getZoomFactor: () => Promise<number>;
  setZoomFactor: (zoomFactor: number) => Promise<number>;
  updateDirtyState: (isDirty: boolean) => void;
  // 获取当前运行平台
  getPlatform: () => string;
  // 监听菜单动作（macOS 应用菜单触发）
  onMenuAction: (callback: (action: string) => void) => () => void;
  getPathForFile: (file: File) => string;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (
    filePath: string,
    content: string,
    baseContent?: string,
  ) => Promise<DocumentWriteResult | void>;
  loadImageAsDataUrl: (source: string) => Promise<string | null>;
  saveImageAttachment: (
    input: SaveImageAttachmentInput,
  ) => Promise<ApiResponse<SaveImageAttachmentResult>>;
  saveAs: (
    content: string,
    defaultFileName?: string,
  ) => Promise<ApiResponse<{ filePath: string }>>;
  confirmCloseUntitled: (
    temporaryTitle?: string,
  ) => Promise<UntitledCloseAction>;
  openDialog: () => Promise<
    ApiResponse<{
      treeData: TreeNode[];
      treeRoot: { title: string; key: string };
      selectedPath: string;
    }>
  >;
  getSelectedPath: () => Promise<string | null>;
  generateTree: (selectedPath: string) => Promise<ApiResponse<TreeInfo>>;
  generateFullTree: (selectedPath: string) => Promise<ApiResponse<TreeInfo>>;
  readDirectory: (
    directoryPath: string,
  ) => Promise<ApiResponse<{ children: TreeNode[] }>>;
  openInExplorer: (targetPath: string) => Promise<boolean>;
  copyPath: (targetPath: string) => Promise<boolean>;
  openInNewWindow: (targetPath: string) => Promise<boolean>;
  listExternalOpenApps: () => Promise<ExternalOpenApp[]>;
  openWithExternalApp: (
    targetPath: string,
    appId: ExternalOpenAppId,
  ) => Promise<boolean>;
  createFile: (
    path: string,
    title: string,
    treeData: TreeNode[],
  ) => Promise<ApiResponse<{ treeData: TreeNode[] }>>;
  createFolder: (
    path: string,
    title: string,
    treeData: TreeNode[],
  ) => Promise<ApiResponse<{ treeData: TreeNode[] }>>;
  rename: (
    path: string,
    title: string,
    treeData: TreeNode[],
  ) => Promise<ApiResponse<{ treeData: TreeNode[] }>>;
  delete: (
    path: string,
    title: string,
    treeData: TreeNode[],
  ) => Promise<ApiResponse<{ treeData: TreeNode[] }>>;
  move: (
    sourcePath: string,
    targetPath: string,
    treeData: TreeNode[],
  ) => Promise<ApiResponse<{ treeData: TreeNode[] }>>;
  // 文件监听
  watchFile: (filePath: string) => Promise<void>;
  unwatchFile: (filePath: string) => Promise<void>;
  watchWorkspace: (rootPath: string) => Promise<void>;
  unwatchWorkspace: (rootPath: string) => Promise<void>;
  onFileChanged: (
    callback: (filePath: string, content: string) => void,
  ) => () => void;
  onWorkspaceChanged: (
    callback: (batch: WorkspaceChangeBatch) => void,
  ) => () => void;
  consumeWindowOpenTarget: () => WindowOpenTarget | null;
  onWindowOpenTarget: (
    callback: (target: WindowOpenTarget) => void,
  ) => () => void;
  listReminders: () => Promise<Reminder[]>;
  createReminder: (input: ReminderInput) => Promise<Reminder>;
  updateReminder: (
    id: string,
    input: Partial<ReminderInput>,
  ) => Promise<Reminder>;
  deleteReminder: (id: string) => Promise<boolean>;
  completeReminder: (id: string) => Promise<Reminder>;
  onRemindersChanged: (callback: (reminders: Reminder[]) => void) => () => void;
  onReminderTriggered: (callback: (reminder: Reminder) => void) => () => void;
  setReminderGlobalShortcut: (
    keys: string[],
  ) => Promise<ShortcutRegistrationResult>;
  setReminderWindowTheme: (theme: ThemeName) => void;
  onReminderWindowThemeChanged: (
    callback: (theme: ThemeName) => void,
  ) => () => void;
  showReminderWindow: () => void;
  hideReminderWindow: () => void;
  returnToMainWindow: () => void;
  resizeReminderWindow: (height: number) => void;
  prewarmReminderEditorWindow: () => void;
  showReminderEditorWindow: (reminderId?: string) => void;
  onReminderEditorRequested: (
    callback: (request: ReminderEditorRequest) => void,
  ) => () => void;
  notifyReminderEditorRendererReady: () => void;
  notifyReminderEditorRequestApplied: (requestId: number) => void;
  resizeReminderEditorWindow: (height: number) => void;
  closeReminderEditorWindow: () => void;
  onReminderWindowShown: (callback: () => void) => () => void;
  setQuickEditorGlobalShortcut: (
    keys: string[],
  ) => Promise<ShortcutRegistrationResult>;
  showQuickEditorWindow: () => void;
  createQuickEditorWindow: (content?: QuickEditorWindowContent) => void;
  syncQuickEditorContent: (content: QuickEditorWindowContent) => void;
  onQuickEditorLinkedTabsChanged: (
    callback: (ids: string[]) => void,
  ) => () => void;
  detachQuickEditorSource: (source: QuickEditorWindowContent["source"]) => void;
  saveQuickEditorContent: (
    content: string,
  ) => Promise<ApiResponse<QuickEditorSaveResult>>;
  flushQuickEditorContent: (
    source: QuickEditorWindowContent["source"],
  ) => Promise<void>;
  onQuickEditorInitialContent: (
    callback: (content: QuickEditorWindowContent) => void,
  ) => () => void;
  onQuickEditorContentUpdated: (
    callback: (content: QuickEditorWindowContent) => void,
  ) => () => void;
  onQuickEditorSourceUpdated: (
    callback: (source: NonNullable<QuickEditorWindowContent["source"]>) => void,
  ) => () => void;
  onQuickEditorSaveState: (
    callback: (state: import("@shared/types").QuickEditorSaveState) => void,
  ) => () => void;
  closeQuickEditorWindow: () => void;
  returnToMainWindowFromQuickEditor: (
    content: QuickEditorWindowContent,
  ) => void;
  getQuickEditorCollapsed: () => Promise<boolean>;
  setQuickEditorCollapsed: (
    collapsed: boolean,
    reduceMotion: boolean,
  ) => Promise<boolean>;
  onQuickEditorCollapsedChanged: (
    callback: (collapsed: boolean) => void,
  ) => () => void;
  consumeQuickEditorContent: () => Promise<QuickEditorWindowContent | null>;
  onQuickEditorContentImported: (
    callback: (content: QuickEditorWindowContent) => void,
  ) => () => void;
  // Notification
  getNotificationConfig: () => Promise<NotificationConfig>;
  setNotificationConfig: (config: NotificationConfig) => Promise<void>;
  testNotificationChannel: (
    type: NotificationChannelType,
  ) => Promise<{ success: boolean; error?: string }>;
  onNotificationConfigChanged: (
    callback: (config: NotificationConfig) => void,
  ) => () => void;
  // Export
  getExportConfig: () => Promise<ExportConfig>;
  setExportConfig: (config: ExportConfig) => Promise<void>;
  exportFile: (filePath: string) => Promise<ExportFileResult>;
  onExportConfigChanged: (
    callback: (config: ExportConfig) => void,
  ) => () => void;
}

export interface GitAPI {
  // 原有的下载和上传方法
  download: (gitConfig: GitConfig) => Promise<GitOperationResponse>;
  upload: (gitConfig: GitConfig) => Promise<GitOperationResponse>;

  // 新增的 Git 操作方法
  detect: (dirPath: string) => Promise<ApiResponse<GitDetectResult>>;
  getCurrentBranch: (dirPath: string) => Promise<ApiResponse<string>>;
  getBranches: (dirPath: string) => Promise<ApiResponse<GitBranch[]>>;
  switchBranch: (dirPath: string, branchName: string) => Promise<ApiResponse>;
  createBranch: (dirPath: string, branchName: string) => Promise<ApiResponse>;
  renameBranch: (
    dirPath: string,
    branchName: string,
    nextBranchName: string,
  ) => Promise<ApiResponse>;
  deleteBranch: (dirPath: string, branchName: string) => Promise<ApiResponse>;
  getStatus: (dirPath: string) => Promise<ApiResponse<GitStatus>>;
  addFiles: (dirPath: string, files: string[]) => Promise<GitOperationResponse>;
  unstageFiles: (
    dirPath: string,
    files: string[],
  ) => Promise<GitOperationResponse>;
  commit: (
    dirPath: string,
    options: GitCommitOptions,
  ) => Promise<GitOperationResponse>;
  push: (dirPath: string) => Promise<GitOperationResponse>;
  pull: (dirPath: string) => Promise<GitOperationResponse>;
  getFileDiff: (
    dirPath: string,
    filePath: string,
  ) => Promise<ApiResponse<string>>;
  getFileHeadContent: (
    dirPath: string,
    filePath: string,
    source?: GitFileContentSource,
  ) => Promise<GitFileContentResponse>;
  discardWorkingTreeFiles: (
    dirPath: string,
    files: string[],
  ) => Promise<ApiResponse<GitDiscardResult>>;
  discardChanges: (dirPath: string, filePath: string) => Promise<ApiResponse>;
  openFile: (dirPath: string, filePath: string) => Promise<ApiResponse<string>>;
  getCommitHistory: (
    dirPath: string,
    skip?: number,
    limit?: number,
  ) => Promise<ApiResponse<GitCommitLogItem[]>>;
  getCommitDetail: (
    dirPath: string,
    hash: string,
  ) => Promise<ApiResponse<GitCommitDetail>>;
  getCommitFileContent: (
    dirPath: string,
    hash: string,
    filePath: string,
    status: GitCommitFileStatus,
    oldPath?: string,
  ) => Promise<ApiResponse<GitCommitFileContent>>;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
    gitAPI: GitAPI;
    __addFileToHistory?: (filePath: string) => void;
    __navigateBack?: () => void;
    __navigateForward?: () => void;
  }
}
