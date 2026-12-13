import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../shared/constants";
import type {
  ApiResponse,
  GitConfig,
  GitStatus,
  GitDiscardResult,
  GitBranch,
  GitCommitOptions,
  GitOperationResponse,
  GitDetectResult,
  GitCommitDetail,
  GitCommitFileContent,
  GitCommitFileStatus,
  GitCommitLogItem,
  GitFileContentSource,
  GitFileContentResponse,
} from "../../shared/types";

export const gitApi = {
  // 原有的下载和上传方法
  download: (gitConfig: GitConfig): Promise<GitOperationResponse> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.DOWNLOAD, gitConfig);
  },

  upload: (gitConfig: GitConfig): Promise<GitOperationResponse> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.UPLOAD, gitConfig);
  },

  // 新增的 Git 操作方法

  // 检测是否为 Git 仓库
  detect: (dirPath: string): Promise<ApiResponse<GitDetectResult>> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.DETECT, dirPath);
  },

  // 获取当前分支
  getCurrentBranch: (dirPath: string): Promise<ApiResponse<string>> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.GET_CURRENT_BRANCH, dirPath);
  },

  // 获取所有分支
  getBranches: (dirPath: string): Promise<ApiResponse<GitBranch[]>> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.GET_BRANCHES, dirPath);
  },

  // 切换分支
  switchBranch: (dirPath: string, branchName: string): Promise<ApiResponse> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.SWITCH_BRANCH,
      dirPath,
      branchName,
    );
  },

  // 创建新分支
  createBranch: (dirPath: string, branchName: string): Promise<ApiResponse> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.CREATE_BRANCH,
      dirPath,
      branchName,
    );
  },

  // 重命名本地分支
  renameBranch: (
    dirPath: string,
    branchName: string,
    nextBranchName: string,
  ): Promise<ApiResponse> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.RENAME_BRANCH,
      dirPath,
      branchName,
      nextBranchName,
    );
  },

  // 删除本地分支
  deleteBranch: (dirPath: string, branchName: string): Promise<ApiResponse> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.DELETE_BRANCH,
      dirPath,
      branchName,
    );
  },

  // 获取 Git 状态
  getStatus: (dirPath: string): Promise<ApiResponse<GitStatus>> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.GET_STATUS, dirPath);
  },

  // 添加文件到暂存区
  addFiles: (
    dirPath: string,
    files: string[],
  ): Promise<GitOperationResponse> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.ADD_FILES, dirPath, files);
  },

  // 取消文件暂存
  unstageFiles: (
    dirPath: string,
    files: string[],
  ): Promise<GitOperationResponse> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.UNSTAGE_FILES, dirPath, files);
  },

  // 提交更改
  commit: (
    dirPath: string,
    options: GitCommitOptions,
  ): Promise<GitOperationResponse> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.COMMIT, dirPath, options);
  },

  // 推送到远程
  push: (dirPath: string): Promise<GitOperationResponse> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.PUSH, dirPath);
  },

  // 从远程拉取
  pull: (dirPath: string): Promise<GitOperationResponse> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.PULL, dirPath);
  },

  // 获取文件差异
  getFileDiff: (
    dirPath: string,
    filePath: string,
  ): Promise<ApiResponse<string>> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.GET_FILE_DIFF,
      dirPath,
      filePath,
    );
  },

  // 获取文件在 HEAD 或暂存区中的内容；图片以 data URL 返回，保留二进制字节。
  getFileHeadContent: (
    dirPath: string,
    filePath: string,
    source?: GitFileContentSource,
  ): Promise<GitFileContentResponse> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.GET_FILE_HEAD_CONTENT,
      dirPath,
      filePath,
      source,
    );
  },

  discardWorkingTreeFiles: (
    dirPath: string,
    files: string[],
  ): Promise<ApiResponse<GitDiscardResult>> =>
    ipcRenderer.invoke(
      IPC_CHANNELS.GIT.DISCARD_WORKING_TREE_FILES,
      dirPath,
      files,
    ),

  // 放弃更改
  discardChanges: (dirPath: string, filePath: string): Promise<ApiResponse> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.DISCARD_CHANGES,
      dirPath,
      filePath,
    );
  },

  // 打开文件
  openFile: (
    dirPath: string,
    filePath: string,
  ): Promise<ApiResponse<string>> => {
    return ipcRenderer.invoke(IPC_CHANNELS.GIT.OPEN_FILE, dirPath, filePath);
  },

  // 获取提交历史
  getCommitHistory: (
    dirPath: string,
    skip?: number,
    limit?: number,
  ): Promise<ApiResponse<GitCommitLogItem[]>> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.GET_COMMIT_HISTORY,
      dirPath,
      skip,
      limit,
    );
  },

  // 获取提交详情
  getCommitDetail: (
    dirPath: string,
    hash: string,
  ): Promise<ApiResponse<GitCommitDetail>> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.GET_COMMIT_DETAIL,
      dirPath,
      hash,
    );
  },

  // 获取提交文件内容
  getCommitFileContent: (
    dirPath: string,
    hash: string,
    filePath: string,
    status: GitCommitFileStatus,
    oldPath?: string,
  ): Promise<ApiResponse<GitCommitFileContent>> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.GIT.GET_COMMIT_FILE_CONTENT,
      dirPath,
      hash,
      filePath,
      status,
      oldPath,
    );
  },
};
