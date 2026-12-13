import type { Block } from "@blocknote/core";

import { notifyGitStatusChange } from "@/features/git/lib/git-status-change";
import { isGitWorkspaceFile } from "./editor-git-actions";
import { EditorCache } from "./editor-cache";
import { EditorBackgroundSaveCoordinator } from "./editor-background-save-coordinator";
import {
  createFileOpenController,
  EditorLoadSession,
} from "./editor-load-session";
import {
  EditorSaveCoordinator,
  type EditorSaveState,
} from "./editor-save-coordinator";
import { FileWatchRegistry } from "./file-watch-registry";
import type { FileWatchSubscriptionOptions } from "./file-watch-registry";
import { RichDocumentSessionManager } from "./rich-document-session-manager";
import { RichDocumentSurfaceRegistry } from "./rich-document-surface-registry";
import { richPaneViewStateRegistry } from "./rich-pane-view-state";
import { useEditorStore } from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";

export const editorCache = new EditorCache<Block[]>({ maxEntries: 24 });
export const editorLoadSession = new EditorLoadSession();
export const richDocumentSurfaceRegistry = new RichDocumentSurfaceRegistry();
export { richPaneViewStateRegistry };
export const richDocumentSessionManager = new RichDocumentSessionManager({
  surfaces: richDocumentSurfaceRegistry,
  viewStates: richPaneViewStateRegistry,
  maxBackgroundSessions: 4,
});
export const backgroundEditorSaveCoordinator =
  new EditorBackgroundSaveCoordinator();

export function createEditorSaveCoordinator(options: {
  write: (path: string, content: string) => Promise<void>;
  onStateChange: (path: string, state: EditorSaveState, error?: Error) => void;
}): EditorSaveCoordinator {
  return new EditorSaveCoordinator({
    delayMs: 800,
    write: options.write,
    onStateChange: options.onStateChange,
  });
}

export const fileOpenController = createFileOpenController({
  read: (path) => window.electronAPI.readFile(path),
  cache: editorCache,
  session: editorLoadSession,
});

export const editorSaveCoordinator = createEditorSaveCoordinator({
  write: async (path, content) => {
    await window.electronAPI.writeFile(path, content);
    const tree = useTreeStore.getState();
    tree.updateNodeContent(path, content);
    const root = tree.treeRoot?.key;
    if (root && isGitWorkspaceFile(root, path)) notifyGitStatusChange(root);
  },
  onStateChange: (path, state, error) => {
    // 写盘队列只知道已序列化的版本，旧写入完成时不能清除实时文档的新编辑。
    if (
      (state === "saving" || state === "clean") &&
      richDocumentSessionManager.getRuntime(path)?.hasPendingDocumentChange?.()
    )
      return;
    useEditorStore
      .getState()
      .setFileSaveState(path, state, error?.message ?? null);
  },
});

export interface FlushEditorChangeOptions {
  reconcileSource?: boolean;
}

type EditorChangeFlusher = (
  options?: FlushEditorChangeOptions,
) => Promise<void>;
const editorChangeFlushers = new Map<string, EditorChangeFlusher>();
const editorChangeCancellers = new Map<string, () => void>();
const fileWatchRegistry = new FileWatchRegistry({
  watch: (path) => {
    void window.electronAPI.watchFile(path);
  },
  unwatch: (path) => {
    void window.electronAPI.unwatchFile(path);
  },
  subscribeGlobal: (listener) => window.electronAPI.onFileChanged(listener),
  isOwnWrite: (path, content) =>
    editorSaveCoordinator.isOwnWrite(path, content),
});

function editorInstanceKey(groupId: string, tabId: string): string {
  return `${groupId}:${tabId}`;
}

export function registerEditorChangeFlusher(
  groupId: string,
  tabId: string,
  flush: EditorChangeFlusher,
  cancel?: () => void,
): () => void {
  const key = editorInstanceKey(groupId, tabId);
  editorChangeFlushers.set(key, flush);
  if (cancel) {
    editorChangeCancellers.set(key, cancel);
  }
  return () => {
    if (editorChangeFlushers.get(key) === flush) {
      editorChangeFlushers.delete(key);
    }
    if (cancel && editorChangeCancellers.get(key) === cancel) {
      editorChangeCancellers.delete(key);
    }
  };
}

export async function flushEditorChange(
  groupId: string,
  tabId: string,
  options?: FlushEditorChangeOptions,
): Promise<void> {
  const flusher = editorChangeFlushers.get(editorInstanceKey(groupId, tabId));
  await flusher?.(options);
}

export function cancelEditorChange(groupId: string, tabId: string): void {
  editorChangeCancellers.get(editorInstanceKey(groupId, tabId))?.();
}

export function subscribeToEditorFile(
  path: string,
  listener: (content: string) => void,
  options?: FileWatchSubscriptionOptions,
): () => void {
  return fileWatchRegistry.subscribe(path, listener, options);
}
