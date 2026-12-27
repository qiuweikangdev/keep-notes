import { ipcMain, type BrowserWindow } from "electron";
import { IPC_CHANNELS } from "../../shared/constants";
import { CodeResult, type ExternalOpenAppId } from "../../shared/types";
import { getBrowserWindow } from "../utils";
import {
  readFileContent,
  loadImageAsDataUrl,
  saveImageAttachment,
  saveAsDialog,
  openDialog,
  getSelectedPath,
  genDirTreByPath,
  genFullDirTreeByPath,
  readDirectoryShallow,
  revealInSystemExplorer,
  copyPathToClipboard,
  listAvailableExternalOpenApps,
  openPathWithExternalApp,
  confirmCloseUntitledDialog,
} from "../file";
import type { SaveImageAttachmentInput } from "../../shared/types";
import { saveEditorDocument } from "../quick-editor-window";
import { openPathInNewWindow } from "../window";
import {
  FileContentWatchRegistry,
  shouldIgnoreFsWatchPath,
  WorkspaceWatchRegistry,
} from "../file-watch";

const fileWatchRegistry = new FileContentWatchRegistry();
const workspaceWatchRegistry = new WorkspaceWatchRegistry();
const watchCleanupWindows = new WeakSet<BrowserWindow>();

function ensureWindowWatchCleanup(win: BrowserWindow): void {
  if (watchCleanupWindows.has(win)) return;

  watchCleanupWindows.add(win);
  const ownerId = win.webContents.id;
  win.once("closed", () => {
    fileWatchRegistry.unwatchOwner(ownerId);
    workspaceWatchRegistry.unwatchOwner(ownerId);
  });
}

export function registerFileIpc(): void {
  ipcMain.handle(IPC_CHANNELS.FILE.READ, async (_, filePath: string) => {
    return readFileContent(filePath);
  });

  ipcMain.handle(
    IPC_CHANNELS.FILE.WRITE,
    async (event, filePath: string, content: string, baseContent?: string) => {
      if (baseContent !== undefined && typeof baseContent !== "string")
        throw new Error("无效的文件版本");
      return saveEditorDocument(
        getBrowserWindow(event),
        filePath,
        content,
        baseContent,
      );
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE.LOAD_IMAGE_AS_DATA_URL,
    async (_, source: string) => {
      return loadImageAsDataUrl(source);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE.SAVE_IMAGE_ATTACHMENT,
    async (_, input: SaveImageAttachmentInput) => {
      return saveImageAttachment(input);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE.SAVE_AS,
    async (event, content: string, defaultFileName?: string) => {
      const win = getBrowserWindow(event);
      if (!win) throw new Error("Window no longer exists");
      return saveAsDialog(win, content, defaultFileName);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE.CONFIRM_CLOSE_UNTITLED,
    async (event, temporaryTitle?: string) => {
      const win = getBrowserWindow(event);
      if (!win) throw new Error("Window no longer exists");
      return confirmCloseUntitledDialog(win, temporaryTitle);
    },
  );

  ipcMain.handle(IPC_CHANNELS.FILE.OPEN_DIALOG, async (event) => {
    const win = getBrowserWindow(event);
    if (!win) throw new Error("Window no longer exists");
    return openDialog(win);
  });

  ipcMain.handle(IPC_CHANNELS.FILE.GET_SELECTED_PATH, async (event) => {
    const win = getBrowserWindow(event);
    if (!win) throw new Error("Window no longer exists");
    return getSelectedPath(win);
  });

  ipcMain.handle(
    IPC_CHANNELS.FILE.GENERATE_TREE,
    async (_, selectedPath: string) => {
      return genDirTreByPath(selectedPath);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE.GENERATE_FULL_TREE,
    async (_, selectedPath: string) => {
      return genFullDirTreeByPath(selectedPath);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE.READ_DIRECTORY,
    async (_, directoryPath: string) => {
      const children = await readDirectoryShallow(directoryPath);
      return {
        code: children ? CodeResult.Success : CodeResult.Fail,
        data: children ? { children } : undefined,
      };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE.OPEN_IN_EXPLORER,
    async (_, targetPath: string) => {
      return revealInSystemExplorer(targetPath);
    },
  );

  ipcMain.handle(IPC_CHANNELS.FILE.COPY_PATH, async (_, targetPath: string) => {
    return copyPathToClipboard(targetPath);
  });

  ipcMain.handle(
    IPC_CHANNELS.FILE.OPEN_IN_NEW_WINDOW,
    async (_, targetPath: string) => {
      return openPathInNewWindow(targetPath);
    },
  );

  ipcMain.handle(IPC_CHANNELS.FILE.LIST_EXTERNAL_OPEN_APPS, async () => {
    return listAvailableExternalOpenApps();
  });

  ipcMain.handle(
    IPC_CHANNELS.FILE.OPEN_WITH_EXTERNAL_APP,
    async (_, targetPath: string, appId: ExternalOpenAppId) => {
      return openPathWithExternalApp(targetPath, appId);
    },
  );

  ipcMain.handle(IPC_CHANNELS.FILE.WATCH, async (event, filePath: string) => {
    if (shouldIgnoreFsWatchPath(filePath)) return;

    const win = getBrowserWindow(event);
    if (!win) return;

    try {
      ensureWindowWatchCleanup(win);
      fileWatchRegistry.watchFile(
        win.webContents.id,
        filePath,
        (changedFilePath, content) => {
          if (win.isDestroyed()) return;
          win.webContents.send(
            IPC_CHANNELS.FILE.ON_FILE_CHANGED,
            changedFilePath,
            content,
          );
        },
      );
    } catch (error) {
      console.error("Failed to watch file:", error);
    }
  });

  ipcMain.handle(IPC_CHANNELS.FILE.UNWATCH, async (event, filePath: string) => {
    const win = getBrowserWindow(event);
    if (!win) return;
    fileWatchRegistry.unwatchFile(win.webContents.id, filePath);
  });

  ipcMain.handle(
    IPC_CHANNELS.FILE.WATCH_WORKSPACE,
    async (event, rootPath: string) => {
      if (shouldIgnoreFsWatchPath(rootPath)) return;

      const win = getBrowserWindow(event);
      if (!win) return;

      try {
        ensureWindowWatchCleanup(win);
        workspaceWatchRegistry.watchWorkspace(
          win.webContents.id,
          rootPath,
          (changeBatch) => {
            if (win.isDestroyed()) return;
            win.webContents.send(
              IPC_CHANNELS.FILE.ON_WORKSPACE_CHANGED,
              changeBatch,
            );
          },
        );
      } catch (error) {
        console.error("Failed to watch workspace:", error);
      }
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.FILE.UNWATCH_WORKSPACE,
    async (event, rootPath: string) => {
      const win = getBrowserWindow(event);
      if (!win) return;
      workspaceWatchRegistry.unwatchWorkspace(win.webContents.id, rootPath);
    },
  );
}
