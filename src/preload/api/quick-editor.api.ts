import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../shared/constants";
import type {
  ApiResponse,
  QuickEditorSaveResult,
  QuickEditorSaveState,
  QuickEditorWindowContent,
  ShortcutRegistrationResult,
} from "../../shared/types";

const quickEditorContentListeners = new Set<
  (content: QuickEditorWindowContent) => void
>();
const pendingQuickEditorContents: QuickEditorWindowContent[] = [];
const quickEditorInitialContentListeners = new Set<
  (content: QuickEditorWindowContent) => void
>();
const pendingQuickEditorInitialContents: QuickEditorWindowContent[] = [];
const quickEditorContentUpdatedListeners = new Set<
  (content: QuickEditorWindowContent) => void
>();
const pendingQuickEditorContentUpdates: QuickEditorWindowContent[] = [];
const openingTabListeners = new Set<(tabId: string) => void>();

function dispatchQuickEditorContent(content: QuickEditorWindowContent): void {
  if (quickEditorContentListeners.size === 0) {
    pendingQuickEditorContents.push(content);
    return;
  }

  quickEditorContentListeners.forEach((listener) => listener(content));
}

function dispatchQuickEditorInitialContent(
  content: QuickEditorWindowContent,
): void {
  if (quickEditorInitialContentListeners.size === 0) {
    pendingQuickEditorInitialContents.push(content);
    return;
  }

  quickEditorInitialContentListeners.forEach((listener) => listener(content));
}

function dispatchQuickEditorContentUpdated(
  content: QuickEditorWindowContent,
): void {
  if (quickEditorContentUpdatedListeners.size === 0) {
    pendingQuickEditorContentUpdates.push(content);
    return;
  }

  quickEditorContentUpdatedListeners.forEach((listener) => listener(content));
}

async function consumeAndDispatchQuickEditorContent(): Promise<void> {
  const content = await ipcRenderer.invoke(
    IPC_CHANNELS.QUICK_EDITOR.CONSUME_CONTENT,
  );
  if (content && typeof content === "object") {
    dispatchQuickEditorContent(content as QuickEditorWindowContent);
  }
}

ipcRenderer.on(IPC_CHANNELS.QUICK_EDITOR.IMPORT_CONTENT, () => {
  void consumeAndDispatchQuickEditorContent();
});

ipcRenderer.on(IPC_CHANNELS.QUICK_EDITOR.INITIAL_CONTENT, (_, content) => {
  if (content && typeof content === "object") {
    dispatchQuickEditorInitialContent(content as QuickEditorWindowContent);
  }
});

ipcRenderer.on(IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED, (_, content) => {
  if (content && typeof content === "object") {
    dispatchQuickEditorContentUpdated(content as QuickEditorWindowContent);
  }
});

export const quickEditorApi = {
  onQuickEditorSaveState: (
    callback: (state: QuickEditorSaveState) => void,
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      state: QuickEditorSaveState,
    ) => callback(state);
    ipcRenderer.on(IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE, listener);
    return () =>
      ipcRenderer.removeListener(
        IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE,
        listener,
      );
  },
  onQuickEditorSourceUpdated: (
    callback: (source: NonNullable<QuickEditorWindowContent["source"]>) => void,
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      source: NonNullable<QuickEditorWindowContent["source"]>,
    ) => callback(source);
    ipcRenderer.on(IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED, listener);
    return () =>
      ipcRenderer.removeListener(
        IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED,
        listener,
      );
  },
  setQuickEditorGlobalShortcut: (
    keys: string[],
  ): Promise<ShortcutRegistrationResult> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.QUICK_EDITOR.SET_GLOBAL_SHORTCUT,
      keys,
    );
  },

  showQuickEditorWindow: (): void => {
    ipcRenderer.send(IPC_CHANNELS.QUICK_EDITOR.SHOW_WINDOW);
  },

  createQuickEditorWindow: (content?: QuickEditorWindowContent): void => {
    ipcRenderer.send(IPC_CHANNELS.QUICK_EDITOR.CREATE_WINDOW, content);
    // 主进程创建浮窗并回传关联关系之前，也要转发来自该标签的输入。
    const source = content?.source;
    if (source)
      openingTabListeners.forEach((listener) => listener(source.tabId));
  },

  onQuickEditorLinkedTabsChanged: (
    callback: (ids: string[]) => void,
  ): (() => void) => {
    const channel = IPC_CHANNELS.QUICK_EDITOR.LINKED_TABS;
    let linkedIds = new Set<string>();
    const onOpening = (id: string) => {
      linkedIds.add(id);
      callback([...linkedIds]);
    };
    const listener = (_event: Electron.IpcRendererEvent, ids: string[]) => {
      linkedIds = new Set(ids);
      callback(ids);
    };
    openingTabListeners.add(onOpening);
    ipcRenderer.on(channel, listener);
    // 页面重新加载时浮窗可能已打开，主动获取一次最新关联列表。
    ipcRenderer.send(channel);
    return () => {
      openingTabListeners.delete(onOpening);
      ipcRenderer.removeListener(channel, listener);
    };
  },

  syncQuickEditorContent: (content: QuickEditorWindowContent): void => {
    ipcRenderer.send(IPC_CHANNELS.QUICK_EDITOR.SYNC_CONTENT, content);
  },

  detachQuickEditorSource: (
    source: QuickEditorWindowContent["source"],
  ): void => {
    ipcRenderer.send(IPC_CHANNELS.QUICK_EDITOR.DETACH_SOURCE, source);
  },

  saveQuickEditorContent: (
    content: string,
  ): Promise<ApiResponse<QuickEditorSaveResult>> => {
    return ipcRenderer.invoke(IPC_CHANNELS.QUICK_EDITOR.SAVE_CONTENT, content);
  },

  flushQuickEditorContent: (
    source: QuickEditorWindowContent["source"],
  ): Promise<void> => {
    return ipcRenderer.invoke(IPC_CHANNELS.QUICK_EDITOR.FLUSH_CONTENT, source);
  },

  onQuickEditorInitialContent: (
    callback: (content: QuickEditorWindowContent) => void,
  ): (() => void) => {
    quickEditorInitialContentListeners.add(callback);

    const pendingContents = pendingQuickEditorInitialContents.splice(0);
    pendingContents.forEach((content) => callback(content));

    return () => {
      quickEditorInitialContentListeners.delete(callback);
    };
  },

  onQuickEditorContentUpdated: (
    callback: (content: QuickEditorWindowContent) => void,
  ): (() => void) => {
    quickEditorContentUpdatedListeners.add(callback);

    const pendingContents = pendingQuickEditorContentUpdates.splice(0);
    pendingContents.forEach((content) => callback(content));

    return () => {
      quickEditorContentUpdatedListeners.delete(callback);
    };
  },

  closeQuickEditorWindow: (): void => {
    ipcRenderer.send(IPC_CHANNELS.QUICK_EDITOR.CLOSE_WINDOW);
  },

  returnToMainWindowFromQuickEditor: (
    content: QuickEditorWindowContent,
  ): void => {
    ipcRenderer.send(IPC_CHANNELS.QUICK_EDITOR.RETURN_TO_MAIN_WINDOW, content);
  },

  getQuickEditorCollapsed: (): Promise<boolean> => {
    return ipcRenderer.invoke(IPC_CHANNELS.QUICK_EDITOR.GET_COLLAPSED);
  },

  setQuickEditorCollapsed: (
    collapsed: boolean,
    reduceMotion: boolean,
  ): Promise<boolean> => {
    return ipcRenderer.invoke(
      IPC_CHANNELS.QUICK_EDITOR.SET_COLLAPSED,
      collapsed,
      reduceMotion,
    );
  },

  onQuickEditorCollapsedChanged: (
    callback: (collapsed: boolean) => void,
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (typeof value === "boolean") callback(value);
    };
    ipcRenderer.on(IPC_CHANNELS.QUICK_EDITOR.COLLAPSED_CHANGED, listener);

    return () => {
      ipcRenderer.removeListener(
        IPC_CHANNELS.QUICK_EDITOR.COLLAPSED_CHANGED,
        listener,
      );
    };
  },

  consumeQuickEditorContent: (): Promise<QuickEditorWindowContent | null> => {
    return ipcRenderer.invoke(IPC_CHANNELS.QUICK_EDITOR.CONSUME_CONTENT);
  },

  onQuickEditorContentImported: (
    callback: (content: QuickEditorWindowContent) => void,
  ): (() => void) => {
    quickEditorContentListeners.add(callback);

    const pendingContents = pendingQuickEditorContents.splice(0);
    pendingContents.forEach((content) => callback(content));

    return () => {
      quickEditorContentListeners.delete(callback);
    };
  },
};
