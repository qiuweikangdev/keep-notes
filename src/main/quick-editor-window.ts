import { join } from "node:path";
import process from "node:process";
import { app, BrowserWindow, globalShortcut, screen } from "electron";
import { is } from "@electron-toolkit/utils";
import icon from "../../resources/icon.png?asset";
import { IPC_CHANNELS } from "../shared/constants";
import type {
  ApiResponse,
  QuickEditorSaveResult,
  QuickEditorWindowContent,
  ShortcutRegistrationResult,
} from "../shared/types";
import { CodeResult } from "../shared/types";
import { mergeDocumentEdits } from "../shared/document-merge";
import { keepConflictCopy, onDocumentCommitted } from "./document-write";
import { readFileContent, saveAsDialog, writeFileContent } from "./file";
import { registerFilePathMove, relocatedPath } from "./file-path-move";
import { handleUpdateWindowClose } from "./update-window-guard";
import { checkAndCloseWindow, focusMainWindow, getMainWindow } from "./window";

const QUICK_EDITOR_WINDOW_WIDTH = 640;
const QUICK_EDITOR_WINDOW_HEIGHT = 420;
const QUICK_EDITOR_WINDOW_MIN_WIDTH = 80;
const QUICK_EDITOR_WINDOW_MIN_HEIGHT = 80;
const QUICK_EDITOR_COLLAPSED_HEIGHT = 38;
const QUICK_EDITOR_EXPAND_RESIZE_THRESHOLD = 100;
const QUICK_EDITOR_COLLAPSE_DURATION = 160;
const QUICK_EDITOR_COLLAPSE_FRAME_INTERVAL = 16;
const MAX_GLOBAL_SHORTCUTS = 4;
const QUICK_EDITOR_ALWAYS_ON_TOP_LEVEL =
  process.platform === "win32" ? "pop-up-menu" : "floating";

interface QuickEditorCollapseState {
  cancelAnimation: (() => void) | null;
  collapsed: boolean;
  expandedHeight: number;
  transition: Promise<boolean> | null;
}

export const DEFAULT_QUICK_EDITOR_SHORTCUT = "CmdOrCtrl+Alt+N";

let quickEditorWindow: BrowserWindow | null = null;
const quickEditorWindows = new Set<BrowserWindow>();
let registeredShortcutKeys: string[] = [];
const closingQuickEditorWindows = new Set<BrowserWindow>();
const closeWithoutReturningWindows = new Set<BrowserWindow>();
const returningToMainWindows = new Set<BrowserWindow>();
const quickEditorMainWindowWasHidden = new Map<BrowserWindow, boolean>();
const pendingQuickEditorContents: Array<{
  mainWindow: BrowserWindow;
  content: QuickEditorWindowContent;
}> = [];
const quickEditorWindowOwners = new Map<BrowserWindow, BrowserWindow>();
const quickEditorWindowSources = new Map<
  BrowserWindow,
  NonNullable<QuickEditorWindowContent["source"]>
>();
const detachedQuickEditorSources = new Map<BrowserWindow, Set<string>>();
type QuickSource = NonNullable<QuickEditorWindowContent["source"]>;

interface LinkedDocument {
  content: string;
  diskContent: string;
  recoveries: Set<Promise<void>>;
}

// 同一主窗口内的多个关联浮窗共享一个工作版本；关闭最后一个窗口后可释放全文。
const documents = new WeakMap<QuickSource, LinkedDocument>();

function bindDocument(
  source: QuickSource,
  content: string,
  diskContent = content,
) {
  const document: LinkedDocument = {
    content,
    diskContent,
    recoveries: new Set(),
  };
  documents.set(source, document);
  return document;
}

interface QuickEditorWriteSnapshot {
  document: LinkedDocument;
  content: string;
  owner: BrowserWindow | null;
  source: QuickSource;
}

interface QuickEditorFileWrite {
  filePath: string;
  error?: Error;
  complete: Promise<void>;
  snapshot: QuickEditorWriteSnapshot;
  isWriting: boolean;
  resolve: () => void;
}

// 只有共享同一底稿的窗口可以合并待写快照。不同会话写同一文件时由 writeDocument 串行核对磁盘。
const quickEditorFileWrites = new Map<LinkedDocument, QuickEditorFileWrite>();
interface PendingMove {
  from: string;
  to: string;
  queued: Map<
    LinkedDocument,
    { path: string; snapshot: QuickEditorWriteSnapshot }
  >;
  complete: Promise<void>;
}
let movingSource: PendingMove | null = null;

registerFilePathMove(async (from, to) => {
  let resume!: () => void;
  const move: PendingMove = {
    from,
    to,
    queued: new Map(),
    complete: new Promise<void>((resolve) => {
      resume = resolve;
    }),
  };
  movingSource = move;
  const finish = (moved: boolean) => {
    if (moved) {
      const affected = Array.from(quickEditorWindowSources).flatMap(
        ([win, source]) => {
          if (!source.filePath) return [];
          const filePath = relocatedPath(source.filePath, from, to);
          return filePath === source.filePath
            ? []
            : [
                {
                  win,
                  source,
                  filePath,
                  previousKey: getQuickEditorSourceKey(source),
                },
              ];
        },
      );
      for (const { win, source, filePath, previousKey } of affected) {
        const owner = getQuickEditorMainWindow(win);
        const detached = owner
          ? detachedQuickEditorSources.get(owner)
          : undefined;
        const wasDetached = detached?.delete(previousKey);
        source.filePath = filePath;
        if (source.repositoryRoot)
          source.repositoryRoot = relocatedPath(
            source.repositoryRoot,
            from,
            to,
          );
        if (wasDetached) detached?.add(getQuickEditorSourceKey(source));
        if (!win.isDestroyed())
          win.webContents.send(
            IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED,
            source,
          );
      }
    }
    movingSource = null;
    // 迁移期间的最后一次输入在成功时写入新路径，失败时仍写回原文件。
    for (const { path, snapshot } of move.queued.values())
      persistQuickEditorFile(
        moved ? relocatedPath(path, from, to) : path,
        snapshot,
      );
    resume();
  };
  try {
    for (const write of quickEditorFileWrites.values()) {
      if (relocatedPath(write.filePath, from, to) === write.filePath) continue;
      await write.complete;
      if (write.error) throw write.error;
    }
    return finish;
  } catch (error) {
    finish(false);
    throw error;
  }
});
const quickEditorCollapseStates = new Map<
  BrowserWindow,
  QuickEditorCollapseState
>();

/** 每个关联会话最多保留一次在途写入和一份最新的待写快照。 */
function persistQuickEditorFile(
  filePath: string,
  snapshot: QuickEditorWriteSnapshot,
): void {
  const linked = snapshot.document;
  if (
    movingSource &&
    relocatedPath(filePath, movingSource.from, movingSource.to) !== filePath
  ) {
    movingSource.queued.set(linked, { path: filePath, snapshot });
    return;
  }
  const current = quickEditorFileWrites.get(linked);
  if (current) {
    current.snapshot = snapshot;
    if (!current.error) return;
    quickEditorFileWrites.delete(linked);
  }

  let resolve!: () => void;
  const complete = new Promise<void>((completeWrite) => {
    resolve = completeWrite;
  });
  const state: QuickEditorFileWrite = {
    filePath,
    complete,
    snapshot,
    isWriting: false,
    resolve,
  };
  quickEditorFileWrites.set(linked, state);

  const drain = async () => {
    if (state.isWriting) return;
    state.isWriting = true;

    while (quickEditorFileWrites.get(linked) === state) {
      const { content, source, owner } = state.snapshot;
      let saved = content;
      try {
        const result = await writeFileContent(
          filePath,
          content,
          linked.diskContent,
        );
        saved = result?.content ?? content;
        const latest = linked.content === content;
        if (latest || !result?.conflictPath)
          linked.diskContent = latest ? saved : content;
        if (latest && saved !== content) {
          linked.content = saved;
          publishDocument(
            source,
            owner,
            content,
            saved,
            null,
            content,
            true,
            saved,
          );
        }
        if (result?.conflictPath) {
          const notice = {
            recovery: true,
            source: null,
            content,
            conflictPath: result.conflictPath,
          };
          if (owner && !owner.isDestroyed())
            owner.webContents.send(
              IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
              notice,
            );
          for (const [win, candidate] of quickEditorWindowSources)
            if (!win.isDestroyed() && documents.get(candidate) === linked)
              win.webContents.send(
                IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
                notice,
              );
        }
      } catch (error) {
        // 写入失败保留最新快照；等待者和关联浮窗都必须得到失败状态。
        state.error = error instanceof Error ? error : new Error(String(error));
        state.isWriting = false;
        publishQuickEditorSaveState(source, state.error.message);
        state.resolve();
        return;
      }

      if (state.snapshot.content === content) {
        quickEditorFileWrites.delete(linked);
        publishQuickEditorSaveState(source, null);
        acknowledgeDocumentSave(owner, source, saved);
        state.resolve();
        return;
      }
    }
  };

  void drain();
}

function acknowledgeDocumentSave(
  owner: BrowserWindow | null,
  source: QuickSource,
  savedContent: string,
) {
  if (
    !owner ||
    owner.isDestroyed() ||
    isDetachedQuickEditorSource(owner, source)
  )
    return;
  owner.webContents.send(IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE, {
    filePath: source.filePath,
    error: null,
    savedContent,
  });
}

function hasPendingWrite(document: LinkedDocument) {
  return (
    quickEditorFileWrites.has(document) ||
    movingSource?.queued.has(document) ||
    document.recoveries.size > 0
  );
}

// 独立窗口只接收已经落盘且底稿一致的新版本。自己的输入仍按原底稿参与合并。
onDocumentCommitted((path, before, saved) => {
  for (const [win, source] of quickEditorWindowSources) {
    if (win.isDestroyed() || source.filePath !== path) continue;
    const document = documents.get(source);
    if (
      !document ||
      hasPendingWrite(document) ||
      document.diskContent !== before ||
      document.content !== before
    )
      continue;
    document.content = saved;
    document.diskContent = saved;
    const owner = getQuickEditorMainWindow(win);
    publishDocument(source, owner, before, saved, null, saved, true, saved);
    acknowledgeDocumentSave(owner, source, saved);
  }
});

function publishQuickEditorSaveState(
  target: QuickSource,
  error: string | null,
): void {
  const document = documents.get(target);
  if (!document) return;
  for (const [win, source] of quickEditorWindowSources) {
    if (documents.get(source) === document && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.QUICK_EDITOR.SAVE_STATE, {
        filePath: source.filePath,
        error,
      });
    }
  }
}

function normalizeQuickEditorSource(
  value: unknown,
): NonNullable<QuickEditorWindowContent["source"]> | null {
  if (!value || typeof value !== "object") return null;

  const { groupId, tabId, filePath, temporaryTitle, repositoryRoot } =
    value as Record<string, unknown>;
  if (
    typeof groupId !== "string" ||
    typeof tabId !== "string" ||
    (typeof filePath !== "string" && filePath !== null) ||
    (typeof temporaryTitle !== "string" &&
      temporaryTitle !== null &&
      temporaryTitle !== undefined) ||
    (typeof temporaryTitle === "string" && temporaryTitle.length > 255) ||
    (typeof repositoryRoot !== "string" &&
      repositoryRoot !== null &&
      repositoryRoot !== undefined)
  ) {
    return null;
  }

  return {
    groupId,
    tabId,
    filePath,
    ...(temporaryTitle === undefined ? {} : { temporaryTitle }),
    ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
  };
}

function normalizeQuickEditorWindowContent(
  value: unknown,
): QuickEditorWindowContent | null {
  if (!value || typeof value !== "object") return null;

  const { content, source } = value as Record<string, unknown>;
  if (typeof content !== "string") return null;
  if (source === null) return { content, source: null };
  const normalizedSource = normalizeQuickEditorSource(source);
  if (!normalizedSource) return null;

  const { baseContent, diskContent, previousSource } = value as Record<
    string,
    unknown
  >;
  return {
    content,
    source: normalizedSource,
    ...(typeof baseContent === "string" ? { baseContent } : {}),
    ...(typeof diskContent === "string" ? { diskContent } : {}),
    ...(previousSource
      ? { previousSource: normalizeQuickEditorSource(previousSource) }
      : {}),
  };
}

function hasSameQuickEditorSource(
  left: NonNullable<QuickEditorWindowContent["source"]>,
  right: NonNullable<QuickEditorWindowContent["source"]>,
): boolean {
  return (
    left.groupId === right.groupId &&
    left.tabId === right.tabId &&
    left.filePath === right.filePath
  );
}

function getQuickEditorSourceKey(
  source: NonNullable<QuickEditorWindowContent["source"]>,
): string {
  return JSON.stringify([source.groupId, source.tabId, source.filePath]);
}

function getQuickEditorMainWindow(win: BrowserWindow): BrowserWindow | null {
  const owner = quickEditorWindowOwners.get(win);
  if (owner) return owner.isDestroyed() ? null : owner;

  const fallback = getMainWindow();
  return fallback && !fallback.isDestroyed() ? fallback : null;
}

/** 只向所属主窗口发布有浮窗的标签 ID，多个浮窗共用同一标签时保留到最后一个关闭。 */
export function publishQuickEditorLinkedTabs(
  owner: BrowserWindow | null,
): void {
  if (!owner || owner.isDestroyed()) return;
  const ids = new Set<string>();
  for (const [win, source] of quickEditorWindowSources) {
    if (!win.isDestroyed() && getQuickEditorMainWindow(win) === owner) {
      ids.add(source.tabId);
    }
  }
  owner.webContents.send(IPC_CHANNELS.QUICK_EDITOR.LINKED_TABS, [...ids]);
}

function resolveQuickEditorMainWindow(
  sourceWindow?: BrowserWindow | null,
): BrowserWindow | null {
  if (sourceWindow) {
    const owner = quickEditorWindowOwners.get(sourceWindow);
    if (owner) return owner.isDestroyed() ? null : owner;
    if (!sourceWindow.isDestroyed()) return sourceWindow;
  }

  const fallback = getMainWindow();
  return fallback && !fallback.isDestroyed() ? fallback : null;
}

function getDetachedSources(
  mainWindow: BrowserWindow,
  create = false,
): Set<string> | undefined {
  const sources = detachedQuickEditorSources.get(mainWindow);
  if (sources || !create) return sources;

  const nextSources = new Set<string>();
  detachedQuickEditorSources.set(mainWindow, nextSources);
  return nextSources;
}

function clearDetachedQuickEditorSource(
  mainWindow: BrowserWindow | null,
  source: NonNullable<QuickEditorWindowContent["source"]>,
): void {
  if (!mainWindow) return;
  const sources = getDetachedSources(mainWindow);
  sources?.delete(getQuickEditorSourceKey(source));
  if (sources?.size === 0) detachedQuickEditorSources.delete(mainWindow);
}

function isDetachedQuickEditorSource(
  mainWindow: BrowserWindow | null,
  source: NonNullable<QuickEditorWindowContent["source"]>,
): boolean {
  return (
    mainWindow !== null &&
    getDetachedSources(mainWindow)?.has(getQuickEditorSourceKey(source)) ===
      true
  );
}

function getKnownQuickEditorSource(
  source: NonNullable<QuickEditorWindowContent["source"]>,
  mainWindow?: BrowserWindow | null,
): NonNullable<QuickEditorWindowContent["source"]> | undefined {
  for (const [win, knownSource] of quickEditorWindowSources) {
    if (mainWindow && getQuickEditorMainWindow(win) !== mainWindow) {
      continue;
    }
    if (hasSameQuickEditorSource(knownSource, source)) return knownSource;
  }
  return undefined;
}

function toElectronAccelerator(key: string): string {
  return key
    .replace(/CmdOrCtrl/g, "CommandOrControl")
    .replace(/ArrowLeft/g, "Left")
    .replace(/ArrowRight/g, "Right")
    .replace(/ArrowUp/g, "Up")
    .replace(/ArrowDown/g, "Down");
}

function getQuickEditorWindowBounds(
  existingWindowCount: number,
): Electron.Rectangle {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { workArea } = display;
  const width = Math.min(QUICK_EDITOR_WINDOW_WIDTH, workArea.width);
  const height = Math.min(QUICK_EDITOR_WINDOW_HEIGHT, workArea.height);
  // 多个浮窗按级联偏移展示，避免新窗口完全遮住已有编辑器。
  const offset = Math.min(existingWindowCount, 6) * 28;
  const centeredX = Math.round(workArea.x + (workArea.width - width) / 2);
  const centeredY = Math.round(workArea.y + (workArea.height - height) / 2);

  return {
    x: Math.min(
      Math.max(workArea.x, centeredX + offset),
      workArea.x + workArea.width - width,
    ),
    y: Math.min(
      Math.max(workArea.y, centeredY + offset),
      workArea.y + workArea.height - height,
    ),
    width,
    height,
  };
}

function revealQuickEditorWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;

  win.show();
  win.focus();
  restoreQuickEditorWindowZOrder(win);
}

function restoreQuickEditorWindowZOrder(win: BrowserWindow): void {
  if (win.isDestroyed()) return;

  // 截图工具等系统窗口结束后可能重新排列应用内窗口；只调整层级，不抢回焦点。
  win.setAlwaysOnTop(true, QUICK_EDITOR_ALWAYS_ON_TOP_LEVEL);
  win.moveTop();
}

function loadQuickEditorWindow(
  win: BrowserWindow,
  hasInitialContent: boolean,
): void {
  // 初始内容在 did-finish-load 后发送，首帧先区分等待载入的文档和可直接输入的空白浮窗。
  const query: Record<string, string> = { window: "quick-editor" };
  if (hasInitialContent) query.initial = "1";
  if (is.dev && process.env.ELECTRON_RENDERER_URL) {
    const rendererUrl = new URL(process.env.ELECTRON_RENDERER_URL);
    rendererUrl.pathname = new URL("quick-editor.html", rendererUrl).pathname;
    for (const [key, value] of Object.entries(query))
      rendererUrl.searchParams.set(key, value);
    void win.loadURL(rendererUrl.toString());
    return;
  }

  void win.loadFile(join(__dirname, "../renderer/quick-editor.html"), {
    query,
  });
}

function createQuickEditorCollapseState(
  expandedHeight: number,
): QuickEditorCollapseState {
  return {
    cancelAnimation: null,
    collapsed: false,
    expandedHeight,
    transition: null,
  };
}

function clearQuickEditorCollapseState(win: BrowserWindow): void {
  const state = quickEditorCollapseStates.get(win);
  state?.cancelAnimation?.();
  quickEditorCollapseStates.delete(win);
}

/** 同步主进程折叠状态，并通知浮窗渲染层更新标题栏与编辑区域。 */
function publishQuickEditorCollapsedState(
  win: BrowserWindow,
  state: QuickEditorCollapseState,
  collapsed: boolean,
): void {
  state.collapsed = collapsed;
  if (!win.isDestroyed()) {
    win.webContents.send(
      IPC_CHANNELS.QUICK_EDITOR.COLLAPSED_CHANGED,
      collapsed,
    );
  }
}

function animateQuickEditorHeight(
  win: BrowserWindow,
  state: QuickEditorCollapseState,
  targetHeight: number,
  reduceMotion: boolean,
): Promise<boolean> {
  const startHeight = win.getBounds().height;
  if (reduceMotion || startHeight === targetHeight) {
    const bounds = win.getBounds();
    win.setBounds({ ...bounds, height: targetHeight });
    return Promise.resolve(true);
  }

  const startedAt = Date.now();

  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    const finish = (completed: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      state.cancelAnimation = null;
      resolve(completed);
    };

    const step = () => {
      if (win.isDestroyed()) {
        finish(false);
        return;
      }

      const elapsed = Math.max(Date.now() - startedAt, 0);
      const progress = Math.min(elapsed / QUICK_EDITOR_COLLAPSE_DURATION, 1);
      const easedProgress = 1 - (1 - progress) ** 3;
      const height = Math.round(
        startHeight + (targetHeight - startHeight) * easedProgress,
      );
      const bounds = win.getBounds();
      win.setBounds({ ...bounds, height });

      if (progress === 1) {
        finish(true);
        return;
      }
      timer = setTimeout(step, QUICK_EDITOR_COLLAPSE_FRAME_INTERVAL);
    };

    state.cancelAnimation = () => finish(false);
    timer = setTimeout(step, QUICK_EDITOR_COLLAPSE_FRAME_INTERVAL);
  });
}

export function showQuickEditorWindow(
  sourceWindow?: BrowserWindow | null,
): BrowserWindow {
  if (quickEditorWindow && !quickEditorWindow.isDestroyed()) {
    revealQuickEditorWindow(quickEditorWindow);
    return quickEditorWindow;
  }

  return createQuickEditorWindow(null, sourceWindow);
}

export function createQuickEditorWindow(
  initialValue: unknown = null,
  sourceWindow?: BrowserWindow | null,
): BrowserWindow {
  const initialContent = normalizeQuickEditorWindowContent(initialValue);
  const mainWindow = resolveQuickEditorMainWindow(sourceWindow);
  const bounds = getQuickEditorWindowBounds(quickEditorWindows.size);
  const win = new BrowserWindow({
    ...bounds,
    minWidth: QUICK_EDITOR_WINDOW_MIN_WIDTH,
    minHeight: QUICK_EDITOR_WINDOW_MIN_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    hasShadow: true,
    title: "快速编辑",
    ...(process.platform !== "darwin" ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.mjs"),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  quickEditorWindows.add(win);
  const restoreOnMainWindowFocus = () => restoreQuickEditorWindowZOrder(win);
  if (mainWindow) {
    quickEditorWindowOwners.set(win, mainWindow);
    // 只有浮窗打开前主窗口本来就隐藏时，关闭浮窗才继续保持应用隐藏。
    quickEditorMainWindowWasHidden.set(win, !mainWindow.isVisible());
    mainWindow.on("focus", restoreOnMainWindowFocus);
  }
  const collapseState = createQuickEditorCollapseState(bounds.height);
  quickEditorCollapseStates.set(win, collapseState);
  if (initialContent?.source) {
    const known = getKnownQuickEditorSource(initialContent.source, mainWindow);
    const existing = known && documents.get(known);
    if (existing) {
      documents.set(initialContent.source, existing);
      initialContent.content = existing.content;
    } else {
      bindDocument(
        initialContent.source,
        initialContent.content,
        initialContent.diskContent,
      );
    }
    quickEditorWindowSources.set(win, initialContent.source);
    // 用户再次从主标签显式创建浮窗时，恢复这条来源的双向实时同步。
    clearDetachedQuickEditorSource(mainWindow, initialContent.source);
    publishQuickEditorLinkedTabs(mainWindow);
  }
  if (!quickEditorWindow || quickEditorWindow.isDestroyed()) {
    quickEditorWindow = win;
  }

  let hasRevealed = false;
  const revealWhenReady = () => {
    if (hasRevealed) return;
    hasRevealed = true;
    revealQuickEditorWindow(win);
  };

  // 部分 Windows 环境不会稳定触发 ready-to-show，页面加载完成也应立即展示。
  win.once("ready-to-show", revealWhenReady);
  win.webContents.once("did-finish-load", revealWhenReady);
  if (initialContent) {
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed()) {
        const source = quickEditorWindowSources.get(win);
        win.webContents.send(
          IPC_CHANNELS.QUICK_EDITOR.INITIAL_CONTENT,
          source
            ? {
                ...initialContent,
                source,
                content:
                  documents.get(source)?.content ?? initialContent.content,
              }
            : initialContent,
        );
      }
    });
  }

  win.on("close", (event) => {
    if (win.isDestroyed()) return;
    if (handleUpdateWindowClose(win, event)) return;

    event.preventDefault();
    // 关闭浮窗只结束浮窗生命周期，不应自动把主窗口带回前台。
    closeWithoutReturningWindows.add(win);
    if (closingQuickEditorWindows.has(win)) return;

    const source = quickEditorWindowSources.get(win);
    if (source?.filePath) {
      closingQuickEditorWindows.add(win);
      void (async () => {
        try {
          // 浮窗已经送入写入队列的内容只需等待。只在检测到新的本地输入时提交快照。
          const read = () =>
            win.webContents.executeJavaScript(
              "window.__getQuickEditorPendingChange ? window.__getQuickEditorPendingChange() : window.__getQuickEditorContent?.()",
            );
          let snapshot: unknown = await read();
          while (!win.isDestroyed()) {
            const currentSource = quickEditorWindowSources.get(win);
            if (!currentSource?.filePath)
              throw new Error("关联文件已变化，请重试。");
            const document = documents.get(currentSource);
            if (typeof snapshot === "string") {
              if (snapshot !== document?.content)
                syncQuickEditorContent(
                  { source: currentSource, content: snapshot },
                  win,
                );
            } else if (snapshot !== null) {
              if (
                !snapshot ||
                typeof snapshot !== "object" ||
                !("content" in snapshot) ||
                typeof snapshot.content !== "string"
              )
                throw new Error("编辑器尚未就绪，请稍后重试");
              syncQuickEditorContent(
                { ...snapshot, source: currentSource },
                win,
              );
            }
            if (document?.recoveries.size)
              await Promise.all(document.recoveries);
            if (quickEditorWindowSources.get(win)?.isConflictDraft) return;
            await flushQuickEditorContent(currentSource);
            if (win.isDestroyed()) return;
            const current: unknown = await read();
            const saving = document && hasPendingWrite(document);
            if (
              currentSource === quickEditorWindowSources.get(win) &&
              !saving &&
              (current === null ||
                (typeof current === "string" && current === snapshot))
            ) {
              win.destroy();
              return;
            }
            snapshot = current;
          }
        } catch (error) {
          publishQuickEditorSaveState(
            source,
            error instanceof Error ? error.message : "保存失败",
          );
        } finally {
          closingQuickEditorWindows.delete(win);
        }
      })();
      return;
    }

    // 关闭入口统一经过脏状态检查，避免标题栏按钮和系统快捷键产生不同行为。
    closingQuickEditorWindows.add(win);
    void checkAndCloseWindow(win, (filePath, content) => {
      associateQuickEditorFile(win, filePath, content);
    }).finally(() => {
      if (!win.isDestroyed()) {
        closingQuickEditorWindows.delete(win);
      }
    });
  });

  win.on("will-resize", (_event, newBounds) => {
    if (!collapseState.collapsed || collapseState.transition) return;
    if (newBounds.height === win.getBounds().height) return;
    if (newBounds.height <= QUICK_EDITOR_EXPAND_RESIZE_THRESHOLD) return;

    // 高度超过阈值后解除折叠，标题栏操作由渲染层按实际高度独立切换。
    collapseState.expandedHeight = Math.max(
      newBounds.height,
      QUICK_EDITOR_WINDOW_MIN_HEIGHT,
    );
    win.setMinimumSize(
      QUICK_EDITOR_WINDOW_MIN_WIDTH,
      QUICK_EDITOR_WINDOW_MIN_HEIGHT,
    );
    publishQuickEditorCollapsedState(win, collapseState, false);
  });

  win.once("closed", () => {
    if (mainWindow) {
      mainWindow.removeListener("focus", restoreOnMainWindowFocus);
    }
    const shouldKeepMainWindowHidden =
      closeWithoutReturningWindows.has(win) &&
      !returningToMainWindows.has(win) &&
      quickEditorMainWindowWasHidden.get(win) === true;
    quickEditorWindows.delete(win);
    quickEditorWindowOwners.delete(win);
    if (quickEditorWindowSources.delete(win))
      publishQuickEditorLinkedTabs(mainWindow);
    quickEditorMainWindowWasHidden.delete(win);
    closingQuickEditorWindows.delete(win);
    closeWithoutReturningWindows.delete(win);
    returningToMainWindows.delete(win);
    clearQuickEditorCollapseState(win);
    if (quickEditorWindow === win) {
      quickEditorWindow =
        [...quickEditorWindows].find((window) => !window.isDestroyed()) ?? null;
    }
    if (shouldKeepMainWindowHidden && process.platform === "darwin") {
      app.hide();
    }
  });

  loadQuickEditorWindow(win, initialContent !== null);
  return win;
}

export function getQuickEditorCollapsed(win: BrowserWindow | null): boolean {
  if (!win || win.isDestroyed() || !quickEditorWindows.has(win)) return false;
  return quickEditorCollapseStates.get(win)?.collapsed ?? false;
}

export function setQuickEditorCollapsed(
  win: BrowserWindow | null,
  collapsed: boolean,
  reduceMotion = false,
): Promise<boolean> {
  if (!win || win.isDestroyed() || !quickEditorWindows.has(win)) {
    return Promise.resolve(false);
  }

  const state = quickEditorCollapseStates.get(win);
  if (!state) return Promise.resolve(false);
  if (state.transition) return state.transition;
  if (state.collapsed === collapsed) return Promise.resolve(collapsed);

  const currentBounds = win.getBounds();
  if (collapsed) {
    state.expandedHeight = Math.max(
      currentBounds.height,
      QUICK_EDITOR_WINDOW_MIN_HEIGHT,
    );
    win.setMinimumSize(
      QUICK_EDITOR_WINDOW_MIN_WIDTH,
      QUICK_EDITOR_COLLAPSED_HEIGHT,
    );
  }

  const targetHeight = collapsed
    ? QUICK_EDITOR_COLLAPSED_HEIGHT
    : Math.max(state.expandedHeight, QUICK_EDITOR_WINDOW_MIN_HEIGHT);

  // 原生窗口尺寸只能由主进程逐帧调整，同时保持当前顶部和水平边界不变。
  const transition = animateQuickEditorHeight(
    win,
    state,
    targetHeight,
    reduceMotion,
  ).then((completed) => {
    if (
      !completed ||
      win.isDestroyed() ||
      quickEditorCollapseStates.get(win) !== state
    ) {
      return false;
    }

    publishQuickEditorCollapsedState(win, state, collapsed);
    if (!collapsed) {
      win.setMinimumSize(
        QUICK_EDITOR_WINDOW_MIN_WIDTH,
        QUICK_EDITOR_WINDOW_MIN_HEIGHT,
      );
    }
    return collapsed;
  });

  state.transition = transition.finally(() => {
    if (quickEditorCollapseStates.get(win) === state) {
      state.transition = null;
    }
  });
  return state.transition;
}

export function closeQuickEditorWindow(
  win: BrowserWindow | null = quickEditorWindow,
): void {
  if (!win || !quickEditorWindows.has(win) || win.isDestroyed()) return;
  win.close();
}

const quickEditorChanging = "浮窗内容正在变化，请稍后重新安装。";

export function getQuickEditorWindowsForUpdate(): BrowserWindow[] {
  const windows = [...quickEditorWindows].filter((win) => !win.isDestroyed());
  if (
    movingSource ||
    windows.some((win) => closingQuickEditorWindows.has(win))
  ) {
    throw new Error(quickEditorChanging);
  }
  return windows;
}

async function readQuickEditorForUpdate(win: BrowserWindow): Promise<string> {
  if (win.isDestroyed() || !quickEditorWindows.has(win))
    throw new Error(quickEditorChanging);
  const snapshot: unknown = await win.webContents
    .executeJavaScript("window.__getQuickEditorContent?.()")
    .catch(() => null);
  if (typeof snapshot !== "string")
    throw new Error("暂时无法读取浮窗内容，请稍后重新安装。");
  return snapshot;
}

async function saveQuickDraftForUpdate(
  win: BrowserWindow,
  content: string,
): Promise<void> {
  const source = quickEditorWindowSources.get(win);
  const result = await saveAsDialog(
    win,
    content,
    source?.temporaryTitle ?? undefined,
  );
  if (result.code !== CodeResult.Success || !result.data) {
    throw new Error(result.message || "已取消安装，草稿和更新包已保留。");
  }
  // 同一份未命名草稿只另存一次。对话框期间有新输入时保留所有浮窗的实时内容。
  const owner = getQuickEditorMainWindow(win);
  for (const [candidate, linked] of quickEditorWindowSources) {
    if (
      candidate === win ||
      !source ||
      getQuickEditorMainWindow(candidate) !== owner ||
      !hasSameQuickEditorSource(linked, source)
    )
      continue;
    if ((await readQuickEditorForUpdate(candidate)) !== content)
      throw new Error(quickEditorChanging);
  }
  if (
    (await readQuickEditorForUpdate(win)) !== content ||
    quickEditorWindowSources.get(win) !== source
  ) {
    throw new Error(quickEditorChanging);
  }
  const saved = associateQuickEditorFile(win, result.data.filePath, content);
  win.webContents.send(IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED, saved);
}

export async function prepareQuickEditorsForUpdate(
  windows: BrowserWindow[],
): Promise<() => Promise<boolean>> {
  for (const win of windows) {
    const content = await readQuickEditorForUpdate(win);
    const source = quickEditorWindowSources.get(win);
    if (source) await Promise.all(documents.get(source)?.recoveries ?? []);
    if (source !== quickEditorWindowSources.get(win))
      throw new Error(quickEditorChanging);
    if (!source?.filePath && (content.trim() || source?.isConflictDraft)) {
      await saveQuickDraftForUpdate(win, content);
    }
  }
  // 等待浮窗的串行写入，也覆盖刚刚返回主窗口、仍有写入在途的浮窗。
  if (movingSource) throw new Error(quickEditorChanging);
  for (const { snapshot } of quickEditorFileWrites.values()) {
    try {
      await flushQuickEditorContent(snapshot.source);
    } catch {
      throw new Error("浮窗文件保存失败，请检查文件后重试。");
    }
  }
  return async () => {
    // 主窗在准备阶段可能继续推送最新正文。以锁定输入后的磁盘内容为准，不能用旧浮窗覆盖。
    for (const win of windows) {
      const path = quickEditorWindowSources.get(win)?.filePath;
      const live = await readQuickEditorForUpdate(win);
      if (path) {
        const saved = await readFileContent(path).catch(() => null);
        if (saved !== live) return false;
      } else if (
        live.trim() ||
        quickEditorWindowSources.get(win)?.isConflictDraft
      )
        return false;
      if (path !== quickEditorWindowSources.get(win)?.filePath) return false;
    }
    return (
      !movingSource &&
      quickEditorFileWrites.size === 0 &&
      !pendingQuickEditorContents.some(
        ({ mainWindow }) => !mainWindow.isDestroyed(),
      )
    );
  };
}

/**
 * 保存成功后由主进程更新浮窗来源，确保后续编辑继续写入新文件，
 * 并把未命名标签同步升级为真实文件标签。
 */
function associateQuickEditorFile(
  win: BrowserWindow,
  filePath: string,
  content: string,
): NonNullable<QuickEditorWindowContent["source"]> {
  const previousSource = quickEditorWindowSources.get(win);
  const savedSource: NonNullable<QuickEditorWindowContent["source"]> = {
    groupId: previousSource?.groupId ?? "quick-editor",
    tabId: previousSource?.tabId ?? `window-${win.webContents.id}`,
    filePath,
    temporaryTitle: null,
    repositoryRoot: null,
  };
  bindDocument(savedSource, content);
  const savedContent: QuickEditorWindowContent = {
    content,
    source: savedSource,
    ...(previousSource?.filePath
      ? { previousSource, baseContent: content }
      : {}),
  };
  const mainWindow = getQuickEditorMainWindow(win);

  for (const candidate of quickEditorWindows) {
    const candidateSource = quickEditorWindowSources.get(candidate);
    const candidateMainWindow = getQuickEditorMainWindow(candidate);
    const isSameDraft =
      candidate === win ||
      (previousSource &&
        candidateSource &&
        candidateMainWindow === mainWindow &&
        hasSameQuickEditorSource(candidateSource, previousSource));
    if (!isSameDraft) continue;

    quickEditorWindowSources.set(candidate, savedSource);
    if (candidate !== win && !candidate.isDestroyed()) {
      candidate.webContents.send(
        IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
        savedContent,
      );
    }
  }

  if (!previousSource) return savedSource;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(
      IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED,
      savedContent,
    );
  }
  return savedSource;
}

export async function saveQuickEditorContent(
  value: unknown,
  win: BrowserWindow | null = quickEditorWindow,
): Promise<ApiResponse<QuickEditorSaveResult>> {
  if (
    typeof value !== "string" ||
    !win ||
    !quickEditorWindows.has(win) ||
    win.isDestroyed()
  ) {
    return { code: CodeResult.Fail, message: "Invalid quick editor content" };
  }

  const source = quickEditorWindowSources.get(win);
  const linked = source && documents.get(source);
  const failed = linked && quickEditorFileWrites.get(linked);
  if (source?.filePath && !failed?.error)
    return { code: CodeResult.Fail, message: "文件状态已变化，请重试保存。" };
  if (!source?.filePath && !source?.isConflictDraft && !value.trim())
    return { code: CodeResult.Fail };

  const result = await saveAsDialog(
    win,
    value,
    source?.temporaryTitle ?? undefined,
  );
  if (result.code === CodeResult.Success && result.data) {
    // 仅解除已由本次另存接管的失败队列，不能丢弃对话框期间到达的后续写入。
    if (linked && failed && quickEditorFileWrites.get(linked) === failed)
      quickEditorFileWrites.delete(linked);
    const savedSource = associateQuickEditorFile(
      win,
      result.data.filePath,
      value,
    );
    return {
      code: CodeResult.Success,
      data: { filePath: result.data.filePath, source: savedSource },
    };
  }
  return {
    code: result.code,
    message: "message" in result ? String(result.message) : undefined,
  };
}

export function returnToMainWindowFromQuickEditor(
  value: unknown,
  win: BrowserWindow | null = quickEditorWindow,
): void {
  const content = normalizeQuickEditorWindowContent(value);
  if (!content || !win || !quickEditorWindows.has(win) || win.isDestroyed()) {
    return;
  }

  const mainWindow = getQuickEditorMainWindow(win);
  if (!mainWindow || mainWindow.isDestroyed()) return;

  // 回传内容绑定到创建浮窗的主窗口，避免其他主窗口获得焦点时误消费。
  pendingQuickEditorContents.push({ mainWindow, content });
  mainWindow.webContents.send(IPC_CHANNELS.QUICK_EDITOR.IMPORT_CONTENT);
  returningToMainWindows.add(win);
  win.destroy();
  focusMainWindow(mainWindow);
}

/** 同一个来源的消息按主进程接收顺序合并。每个接收者都要核对自己编辑前的版本。 */
function publishDocument(
  source: QuickSource,
  owner: BrowserWindow | null,
  previous: string,
  content: string,
  sender: BrowserWindow | null,
  submitted: string,
  versioned = true,
  diskContent?: string,
) {
  const send = (win: BrowserWindow, target: QuickSource) => {
    if (win.isDestroyed() || (win === sender && submitted === content)) return;
    const baseContent = win === sender ? submitted : previous;
    win.webContents.send(IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED, {
      source: target,
      content,
      ...(versioned ? { baseContent } : {}),
      ...(diskContent !== undefined ? { diskContent } : {}),
    });
  };
  if (owner && !isDetachedQuickEditorSource(owner, source)) send(owner, source);
  for (const [win, linked] of quickEditorWindowSources) {
    if (
      getQuickEditorMainWindow(win) !== owner ||
      documents.get(linked) !== documents.get(source)
    )
      continue;
    send(win, linked);
  }
}

// 先把第二份完整版本放在可恢复的位置，再允许冲突方切换回共享正文。
function preserveConflict(
  document: LinkedDocument,
  source: QuickSource,
  owner: BrowserWindow | null,
  sender: BrowserWindow,
  submitted: string,
) {
  const save = async () => {
    let conflictPath: string | undefined;
    if (source.filePath) {
      try {
        conflictPath = await keepConflictCopy(source.filePath, submitted);
      } catch {
        // 原目录不可写时优先把完整版本交给主窗口，主窗口已关闭则在发送端保留独立草稿。
      }
    }
    if (owner && !owner.isDestroyed()) {
      owner.webContents.send(IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED, {
        recovery: true,
        conflictPath,
        source: null,
        content: submitted,
      });
    } else if (!conflictPath) {
      // 单独解除冲突窗口的关联，不能把仍在编辑原文件的其他浮窗一起带到另存位置。
      if (
        sender.isDestroyed() ||
        quickEditorWindowSources.get(sender) !== source
      )
        throw new Error("无法保留冲突副本，请检查当前文件。");
      const draft: QuickSource = {
        groupId: "quick-editor",
        tabId: `recovery-${sender.webContents.id}`,
        filePath: null,
        temporaryTitle: "冲突副本",
        isConflictDraft: true,
      };
      quickEditorWindowSources.set(sender, draft);
      sender.webContents.send(IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED, draft);
      return;
    }
    if (!sender.isDestroyed()) {
      sender.webContents.send(IPC_CHANNELS.QUICK_EDITOR.CONTENT_UPDATED, {
        source,
        baseContent: submitted,
        content: document.content,
        ...(sender === owner ? {} : { recovery: true, conflictPath }),
      });
    }
  };
  const pending = save();
  document.recoveries.add(pending);
  void pending.then(
    () => document.recoveries.delete(pending),
    () => {
      /* 保存失败时关闭流程仍须阻止销毁原窗口。 */
    },
  );
}

function rebindSource(
  owner: BrowserWindow,
  previous: QuickSource,
  next: QuickSource,
  diskContent: string,
) {
  const original = getKnownQuickEditorSource(previous, owner);
  if (!original || original.tabId !== next.tabId) return;
  const document = documents.get(original);
  if (!document) return;
  clearDetachedQuickEditorSource(owner, original);
  // 为新路径建立独立写入身份，旧路径上还在途的回执不能修改新文件的基线。
  const samePath = previous.filePath === next.filePath;
  const updated = samePath
    ? document
    : bindDocument(next, document.content, diskContent);
  documents.set(next, updated);
  for (const [win, linked] of quickEditorWindowSources) {
    if (
      getQuickEditorMainWindow(win) !== owner ||
      !hasSameQuickEditorSource(linked, previous)
    )
      continue;
    quickEditorWindowSources.set(win, next);
    if (!win.isDestroyed())
      win.webContents.send(IPC_CHANNELS.QUICK_EDITOR.SOURCE_UPDATED, next);
  }
  return next;
}

export function syncQuickEditorContent(
  value: unknown,
  sender: BrowserWindow | null = null,
): void {
  const incoming = normalizeQuickEditorWindowContent(value);
  if (!incoming?.source) return;
  const quick = sender && quickEditorWindows.has(sender) ? sender : null;
  const owner = quick
    ? getQuickEditorMainWindow(quick)
    : (sender ?? getMainWindow());
  const source = quick
    ? quickEditorWindowSources.get(quick)
    : ((owner && incoming.previousSource
        ? rebindSource(
            owner,
            incoming.previousSource,
            incoming.source,
            incoming.diskContent ?? incoming.content,
          )
        : undefined) ?? getKnownQuickEditorSource(incoming.source, owner));
  if (!source) return;
  const document = documents.get(source);
  if (!document) return;
  const previous = document.content;
  const content =
    incoming.baseContent === undefined
      ? incoming.content
      : mergeDocumentEdits(incoming.baseContent, previous, incoming.content);
  if (content === null) {
    if (sender)
      preserveConflict(document, source, owner, sender, incoming.content);
    return;
  }
  document.content = content;
  if (!quick) {
    clearDetachedQuickEditorSource(owner, source);
    if (incoming.diskContent !== undefined)
      document.diskContent = incoming.diskContent;
  } else if (
    source.filePath &&
    (previous !== content || document.diskContent !== content)
  ) {
    // 路径只取自主进程记录的关联关系，避免写入浮窗临时传来的其他路径。
    persistQuickEditorFile(source.filePath, {
      content,
      document,
      owner,
      source,
    });
  }
  publishDocument(
    source,
    owner,
    previous,
    content,
    sender,
    incoming.content,
    incoming.baseContent !== undefined,
    incoming.diskContent,
  );
}

/** 主标签的自动保存和浮窗实时写入排在同一条队列，不让迟到的主窗请求重新覆盖。 */
export async function saveEditorDocument(
  owner: BrowserWindow | null,
  path: string,
  content: string,
  baseContent?: string,
) {
  if (owner && baseContent !== undefined) {
    for (const [win, source] of quickEditorWindowSources) {
      if (
        source.filePath !== path ||
        getQuickEditorMainWindow(win) !== owner ||
        isDetachedQuickEditorSource(owner, source)
      )
        continue;
      const document = documents.get(source);
      if (!document) continue;
      await Promise.all(document.recoveries);
      persistQuickEditorFile(path, {
        document,
        source,
        owner,
        content: document.content,
      });
      await flushQuickEditorContent(source);
      if (document.diskContent !== content)
        return { content: document.diskContent };
      return;
    }
  }
  return writeFileContent(path, content, baseContent);
}

/** 标签关闭后停止把关联浮窗的实时输入推回主窗口，避免自动重建标签。 */
export function detachQuickEditorSource(
  value: unknown,
  sourceWindow?: BrowserWindow | null,
): void {
  const source = normalizeQuickEditorSource(value);
  if (!source) return;

  const mainWindow = resolveQuickEditorMainWindow(sourceWindow);
  if (!mainWindow) return;
  if (!getKnownQuickEditorSource(source, mainWindow)) return;
  getDetachedSources(mainWindow, true)?.add(getQuickEditorSourceKey(source));
}

async function flushLinkedWrite(document: LinkedDocument): Promise<void> {
  // 路径迁移恢复写入后再取任务，避免重命名中途关闭窗口时提前返回。
  if (movingSource?.queued.has(document)) await movingSource.complete;
  const pending = quickEditorFileWrites.get(document);
  if (pending?.error)
    persistQuickEditorFile(pending.filePath, pending.snapshot);
  const current = quickEditorFileWrites.get(document);
  await current?.complete;
  if (current?.error) throw current.error;
}

/** 等待关联浮窗的最新快照落盘，避免 Git 回滚与旧写入任务交错。 */
export async function flushQuickEditorContent(
  source: unknown,
  sender?: BrowserWindow | null,
): Promise<void> {
  const normalized = normalizeQuickEditorSource(source);
  if (!normalized?.filePath) return;
  // IPC 传回的是结构化副本。按发送窗口选择会话，不能替别的窗口重试或清除错误。
  const target = sender
    ? quickEditorWindowSources.get(sender)
    : (source as QuickSource);
  const linked = target && documents.get(target);
  if (sender && (!linked || target?.filePath !== normalized.filePath))
    throw new Error("关联文件已变化，请重试。");
  if (linked) return flushLinkedWrite(linked);

  // 未指定窗口且只有路径信息时，等待该路径下的所有独立版本。
  const versions = new Set<LinkedDocument>();
  for (const [document, write] of quickEditorFileWrites)
    if (write.filePath === normalized.filePath) versions.add(document);
  for (const [document, { path }] of movingSource?.queued ?? [])
    if (path === normalized.filePath) versions.add(document);
  await Promise.all(Array.from(versions, flushLinkedWrite));
}

/** 将浮窗文件操作请求转交给主窗口，主窗口负责复用完整的编辑器与 Git 状态。 */
/** 回滚完成后销毁同一来源的浮窗，避免旧快照重新写回已回滚文件。 */
export function consumePendingQuickEditorContent(
  mainWindow?: BrowserWindow | null,
): QuickEditorWindowContent | null {
  const pendingIndex = mainWindow
    ? pendingQuickEditorContents.findIndex(
        (pending) => pending.mainWindow === mainWindow,
      )
    : 0;
  if (pendingIndex < 0) return null;

  return pendingQuickEditorContents.splice(pendingIndex, 1)[0]?.content ?? null;
}

export function destroyQuickEditorWindow(): void {
  const windows = [...quickEditorWindows];
  windows.forEach(clearQuickEditorCollapseState);
  quickEditorWindows.clear();
  quickEditorWindowOwners.clear();
  quickEditorWindowSources.clear();
  quickEditorMainWindowWasHidden.clear();
  closingQuickEditorWindows.clear();
  closeWithoutReturningWindows.clear();
  returningToMainWindows.clear();
  quickEditorWindow = null;
  windows.forEach((win) => {
    if (!win.isDestroyed()) win.destroy();
  });
}

function unregisterKeys(keys: string[]): void {
  keys.forEach((key) => globalShortcut.unregister(toElectronAccelerator(key)));
}

function registerKeys(keys: string[]): string[] {
  const failures: string[] = [];
  keys.forEach((key) => {
    try {
      if (
        !globalShortcut.register(
          toElectronAccelerator(key),
          showQuickEditorWindow,
        )
      ) {
        failures.push(key);
      }
    } catch {
      failures.push(key);
    }
  });
  return failures;
}

export function configureQuickEditorGlobalShortcuts(
  keys: string[],
): ShortcutRegistrationResult {
  const normalizedKeys = [...new Set(keys.map((key) => key.trim()))]
    .filter(Boolean)
    .slice(0, MAX_GLOBAL_SHORTCUTS);

  if (
    normalizedKeys.length === registeredShortcutKeys.length &&
    normalizedKeys.every((key, index) => key === registeredShortcutKeys[index])
  ) {
    return { success: true, failedKeys: [] };
  }

  const previousKeys = [...registeredShortcutKeys];
  unregisterKeys(previousKeys);

  const failedKeys = registerKeys(normalizedKeys);
  if (failedKeys.length === 0) {
    registeredShortcutKeys = normalizedKeys;
    return { success: true, failedKeys: [] };
  }

  unregisterKeys(normalizedKeys.filter((key) => !failedKeys.includes(key)));
  const rollbackFailures = registerKeys(previousKeys);
  registeredShortcutKeys = previousKeys.filter(
    (key) => !rollbackFailures.includes(key),
  );

  return { success: false, failedKeys };
}

export function disposeQuickEditorWindow(): void {
  unregisterKeys(registeredShortcutKeys);
  registeredShortcutKeys = [];
  pendingQuickEditorContents.length = 0;
  detachedQuickEditorSources.clear();
  destroyQuickEditorWindow();
}
