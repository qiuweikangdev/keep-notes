import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent,
} from "react";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote, useEditorChange } from "@blocknote/react";
import { MarkdownHeader } from "./markdown-header";
import type { RichEditor as CoreBlockNoteEditor } from "../lib/editor-types";
import { TextSelection } from "@tiptap/pm/state";
import { ChevronDown, ChevronUp, Info, X } from "lucide-react";
import type {
  CloseSaveSnapshot,
  QuickEditorWindowContent,
} from "@shared/types";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { DialogResizeHandles } from "@/components/ui/dialog-resize-handles";
import { DiffViewer } from "@/features/diff";
import {
  DIFF_NO_CHANGES_MESSAGE,
  DIFF_NO_DIFF_MESSAGE,
} from "@/features/diff/lib/diff-toast";
import { areDiffContentsEqual } from "@/features/diff/lib/diff-content";
import { useTheme } from "@/hooks/use-theme";
import { useResizableDialog } from "@/hooks/use-resizable-dialog";
import { useEditorStore, type EditorMode } from "@/store/editor.store";
import { CodeResult } from "@/types";
import { getRevealInFileManagerLabel } from "@/features/file-tree/utils";
import { hasNoHeadVersion, toGitRelativePath } from "../lib/editor-git-actions";
import { editorSchema } from "../lib/blocknote-schema";
import {
  moveCursorAfterUploadedImage,
  readImageFileAsDataUrl,
  type UploadedImageCursorEditor,
} from "../lib/editor-image";
import { EDITOR_EMPTY_PLACEHOLDER } from "../lib/editor-placeholder";
import { EditorReplacementHistory } from "../lib/editor-replacement-history";
import {
  configureRichTextUndoHistory,
  resetRichTextUndoHistory,
  runWithoutRichTextUndoHistory,
} from "../lib/editor-undo-history";
import { scheduleStableEditorBlockScroll } from "../lib/editor-viewport";
import {
  clearEditorFindHighlights,
  renderEditorFindHighlightFallback,
  selectEditorFindRanges,
  scrollRangeIntoView,
} from "../lib/editor-find-highlights";
import {
  findTextMatches,
  getSteppedMatchIndex,
  replaceAllTextMatches,
  replaceTextMatch,
  type FindTextOptions,
} from "../lib/find-in-file";
import {
  parseMarkdown,
  preserveMarkdownSource,
  resolveEditorImageUrl,
  serializeMarkdown,
} from "../lib/markdown";
import {
  findRichMatches,
  replaceRichMatches,
  richMatchRange,
  richMatchRanges,
  revealCodeHit,
  undoRichReplacement,
} from "../lib/rich-find";
import { FindWidget } from "./find-widget";
import { MarkdownSourceEditor } from "./markdown-source-editor";
import { revealSourceMatch } from "../lib/source-find-highlight";
import {
  createRichEditorBlockDragAutoScroller,
  createRichEditorSelectionDragGuardPlugin,
  EditorFormattingToolbar,
  EditorSideMenuController,
  RichEditorSlashMenuController,
  copyMarkupSelectionAsPlainText,
  focusEditorOutlineBlock,
  getRichEditorInlineContentFromTarget,
  handleRichEditorHeadingShortcut,
  handleRichEditorSelectAllShortcut,
  pasteExternalHTMLTables,
  pasteMarkupAsPlainText,
  patchTableHandlesCellSelection,
  RICH_EDITOR_SELECTION_DRAG_LOCK_CLASS,
  registerRichEditorSelectionDragGuardPlugin,
  richEditorDefaultUIProps,
  scrollRichEditorDuringBlockDrag,
  shouldPreventRichEditorGutterSelectionDrag,
  unregisterRichEditorSelectionDragGuardPlugin,
  type RichEditorSelectionDragBounds,
  type RichEditorSelectionDragPointer,
} from "./blocknote-editor";
import { QuickEditorActionsMenu } from "./quick-editor-actions-menu";
import {
  extractQuickEditorOutlineHeadings,
  QuickEditorOutline,
  type QuickEditorOutlineHeading,
} from "./quick-editor-outline";

import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import "@/styles/blocknote-overrides.css";
import "./quick-editor-window.css";

const QUICK_EDITOR_MORE_ACTIONS_MIN_HEIGHT = 200;
const QUICK_EDITOR_TOAST_DURATION = 3000;
const NOOP = () => undefined;

interface QuickEditorDiffState {
  fileName: string;
  newContent: string;
  oldContent: string;
}

interface QuickEditorBlock {
  children?: QuickEditorBlock[];
  content?: unknown;
  type: string;
}

interface QuickEditorBridgeWindow extends Window {
  __getQuickEditorContent?: () => Promise<string>;
  __getQuickEditorPendingChange?: () => Promise<{
    content: string;
    baseContent?: string;
  } | null>;
  __getNextDirtyEditor?: () => Promise<CloseSaveSnapshot | null>;
  __onCloseSaveSuccess?: (
    groupId: string,
    tabId: string,
    filePath: string | null,
    savedContent: string,
  ) => Promise<void>;
}

const QUICK_EDITOR_GROUP_ID = "quick-editor";
const QUICK_EDITOR_TAB_ID = "quick-editor-draft";

type DiscardKind = "tracked" | "untracked";

async function getQuickDiscardKind(
  root: string,
  relativePath: string,
  content: string,
): Promise<DiscardKind | "unchanged" | null> {
  // 放弃只恢复到暂存区，不能把仅暂存的修改算在内。
  const index = await window.gitAPI.getFileHeadContent(
    root,
    relativePath,
    "INDEX",
  );
  if (index.code === CodeResult.Success) {
    if (typeof index.data !== "string") return null;
    return areDiffContentsEqual(index.data, content) ? "unchanged" : "tracked";
  }

  // 未跟踪文件即使是空文件也会被删除，必须通过 Git 状态确认。
  const status = await window.gitAPI.getStatus(root);
  return status.code === CodeResult.Success &&
    status.data?.not_added.includes(relativePath)
    ? "untracked"
    : null;
}

function inlineContentHasText(content: unknown): boolean {
  if (typeof content === "string") return content.trim().length > 0;
  if (!Array.isArray(content)) return false;

  return content.some((item) => {
    if (typeof item === "string") return item.trim().length > 0;
    if (!item || typeof item !== "object") return false;

    const record = item as Record<string, unknown>;
    return (
      inlineContentHasText(record.text) || inlineContentHasText(record.content)
    );
  });
}

export function hasMeaningfulQuickEditorContent(
  blocks: readonly QuickEditorBlock[],
): boolean {
  return blocks.some((block) => {
    if (block.type !== "paragraph") return true;
    if (inlineContentHasText(block.content)) return true;
    return block.children
      ? hasMeaningfulQuickEditorContent(block.children)
      : false;
  });
}

export async function uploadQuickEditorImage(file: File): Promise<string> {
  const dataUrl = await readImageFileAsDataUrl(file);
  if (!dataUrl) {
    throw new Error("Only image files can be uploaded from the editor");
  }

  return dataUrl;
}

export function createQuickEditorImageUploader(
  getEditor: () => UploadedImageCursorEditor | null,
  schedule: (callback: () => void) => unknown,
) {
  return async (file: File, blockId?: string): Promise<string> => {
    const url = await uploadQuickEditorImage(file);
    schedule(() => {
      moveCursorAfterUploadedImage(getEditor(), blockId);
    });
    return url;
  };
}

export function resolveQuickEditorMarkdown(
  source: string | null,
  baseline: string | null,
  serialized: string,
): string {
  if (source === null || baseline === null) return serialized;
  if (serialized === baseline) return source;
  return preserveMarkdownSource(source, baseline, serialized);
}

function hasUnsavedQuickEditorContent(
  content: string,
  source: QuickEditorWindowContent["source"],
): boolean {
  return (
    !source?.filePath &&
    (source?.isConflictDraft === true || content.trim().length > 0)
  );
}

function findQuickEditorBlockElement(root: Element | null, blockId: string) {
  return getQuickEditorBlockElementLookup(root).get(blockId) ?? null;
}

function getQuickEditorBlockElementLookup(root: Element | null) {
  const elements = root?.querySelectorAll<HTMLElement>(
    '[data-node-type="blockOuter"][data-id]',
  );
  return new Map(
    Array.from(elements ?? [], (element) => [element.dataset.id, element]),
  );
}

function quickEditorHeadingSnapshotsEqual(
  previous: readonly QuickEditorOutlineHeading[],
  next: readonly QuickEditorOutlineHeading[],
) {
  return (
    previous.length === next.length &&
    previous.every((heading, index) => {
      const candidate = next[index];
      return (
        candidate?.id === heading.id &&
        candidate.level === heading.level &&
        candidate.text === heading.text
      );
    })
  );
}

export function QuickEditorWindow() {
  const [saveError, setSaveError] = useState<string | null>(null);
  const appearance = useEditorStore((state) => state.appearance);
  const { isDark } = useTheme({ transparentBackground: true });
  const dirtyRef = useRef(false);
  const returnInProgressRef = useRef(false);
  const sourceRef = useRef<QuickEditorWindowContent["source"]>(null);
  const sourceMarkdownRef = useRef("");
  const sourceModeRichSnapshotRef = useRef<string | null>(null);
  const pendingMarkdownRef = useRef<string | null>(null);
  const applyingSnapshotRef = useRef(false);
  const lastSyncedContentRef = useRef<string | null>(null);
  const serializedBaselineRef = useRef<string | null>(null);
  const syncRevisionRef = useRef(0);
  const serializingRef = useRef<Promise<void> | null>(null);
  const localChangeRef = useRef(false);
  const mountedRef = useRef(false);
  const isCurrentRevision = useCallback(
    (revision: number) =>
      mountedRef.current && revision === syncRevisionRef.current,
    [],
  );
  const editorRef = useRef<CoreBlockNoteEditor | null>(null);
  const sourceEditorRef = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const selectionDragBoundsRef = useRef<RichEditorSelectionDragBounds | null>(
    null,
  );
  const selectionDragPointerRef = useRef<RichEditorSelectionDragPointer | null>(
    null,
  );
  const selectionDragAnchorRef = useRef<number | null>(null);
  const blockDragActiveRef = useRef(false);
  const blockDragAutoScrollerRef = useRef<ReturnType<
    typeof createRichEditorBlockDragAutoScroller
  > | null>(null);
  const activeHeadingFrameRef = useRef<number | null>(null);
  const outlineScrollTokenRef = useRef(0);
  const programmaticOutlineScrollRef = useRef(false);
  const isFindOpenRef = useRef(false);
  const isOutlineOpenRef = useRef(false);
  const outlineDirtyRef = useRef(true);
  const outlineHeadingsRef = useRef<QuickEditorOutlineHeading[]>([]);
  const activeHeadingIdRef = useRef<string | null>(null);
  const replacementUndoStackRef = useRef(new EditorReplacementHistory());
  const toastTimerRef = useRef<number | null>(null);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [linkedFilePath, setLinkedFilePath] = useState<string | null>(null);
  const [hasUnlinkedContent, setHasUnlinkedContent] = useState(false);
  const [linkedRepositoryRoot, setLinkedRepositoryRoot] = useState<
    string | null
  >(null);
  const [isGitRepo, setIsGitRepo] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState<DiscardKind | null>(
    null,
  );

  blockDragAutoScrollerRef.current ??= createRichEditorBlockDragAutoScroller(
    () => scrollContainerRef.current,
  );
  const [diffState, setDiffState] = useState<QuickEditorDiffState | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<EditorMode>("rich");
  const [richLoadFailed, setRichLoadFailed] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(
    () => new URLSearchParams(window.location.search).get("initial") === "1",
  );
  const [sourceMarkdown, setSourceMarkdown] = useState("");
  const [hasMoreActionsHeight, setHasMoreActionsHeight] = useState(
    () => window.innerHeight > QUICK_EDITOR_MORE_ACTIONS_MIN_HEIGHT,
  );
  const [isCollapseStateReady, setIsCollapseStateReady] = useState(false);
  const [collapseTarget, setCollapseTarget] = useState<boolean | null>(null);
  const [isCollapseTransitioning, setIsCollapseTransitioning] = useState(false);
  const [isFindOpen, setIsFindOpen] = useState(false);
  const [findFocusRequestKey, setFindFocusRequestKey] = useState(0);
  const [isReplaceOpen, setIsReplaceOpen] = useState(false);
  const [isOutlineOpen, setIsOutlineOpen] = useState(false);
  const [outlineHeadings, setOutlineHeadings] = useState<
    QuickEditorOutlineHeading[]
  >([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [, refreshFind] = useState(0);
  const [navigationRequest, setNavigationRequest] = useState(0);
  const lastFindTarget = useRef("");
  const [findQuery, setFindQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [findOptions, setFindOptions] = useState<FindTextOptions>({});
  const [activeFindIndex, setActiveFindIndex] = useState(-1);
  const handleImageUploadRef = useRef(
    createQuickEditorImageUploader(
      () => editorRef.current,
      (callback) => window.setTimeout(callback, 0),
    ),
  );
  const resolveQuickEditorFileUrl = useCallback(async (url: string) => {
    const resolvedUrl = resolveEditorImageUrl(
      url,
      sourceRef.current?.filePath ?? null,
    );
    try {
      // 图片仅在编辑器 DOM 中使用 Data URL，BlockNote 节点仍保存 Markdown 原始路径。
      return (
        (await window.electronAPI.loadImageAsDataUrl(resolvedUrl)) ??
        resolvedUrl
      );
    } catch {
      return resolvedUrl;
    }
  }, []);
  const editor = useCreateBlockNote({
    placeholders: { default: EDITOR_EMPTY_PLACEHOLDER },
    schema: editorSchema,
    resolveFileUrl: resolveQuickEditorFileUrl,
    uploadFile: handleImageUploadRef.current,
  });
  editorRef.current = editor;
  // useCreateBlockNote 返回时扩展已经初始化；同步打补丁，避免 BlockNoteView 首次渲染时 selector 先执行。
  patchTableHandlesCellSelection(editor);

  const handleRichEditorPasteCapture = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      if (
        !pasteExternalHTMLTables(editor, event.nativeEvent) &&
        !pasteMarkupAsPlainText(editor, event.nativeEvent)
      ) {
        return;
      }

      // 浮动窗口与主编辑器共用外部表格和源码标签的粘贴规则。
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
    },
    [editor],
  );

  useEffect(() => {
    if (editorMode !== "rich") return;
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;

    const handleNativeCopy = (event: ClipboardEvent) => {
      copyMarkupSelectionAsPlainText(editor, event);
    };
    scrollContainer.addEventListener("copy", handleNativeCopy);
    return () => scrollContainer.removeEventListener("copy", handleNativeCopy);
  }, [editor, editorMode]);

  useLayoutEffect(() => {
    // 与面板富文本共用撤销深度，避免独立窗口在长时间编辑后过早丢失撤销记录。
    configureRichTextUndoHistory(editor);
    patchTableHandlesCellSelection(editor);
  }, [editor]);

  const updateActiveHeading = useCallback((nextHeadingId: string | null) => {
    if (activeHeadingIdRef.current === nextHeadingId) return;
    activeHeadingIdRef.current = nextHeadingId;
    setActiveHeadingId(nextHeadingId);
  }, []);

  const cancelActiveHeadingUpdate = useCallback(() => {
    if (activeHeadingFrameRef.current === null) return;
    window.cancelAnimationFrame(activeHeadingFrameRef.current);
    activeHeadingFrameRef.current = null;
  }, []);

  const scheduleActiveHeadingUpdate = useCallback(() => {
    if (
      !isOutlineOpenRef.current ||
      programmaticOutlineScrollRef.current ||
      activeHeadingFrameRef.current !== null
    ) {
      return;
    }

    // 打开、内容刷新与滚动共用同一帧调度，避免重复读取布局。
    activeHeadingFrameRef.current = window.requestAnimationFrame(() => {
      activeHeadingFrameRef.current = null;
      if (programmaticOutlineScrollRef.current) return;
      const container = scrollContainerRef.current;
      const headings = outlineHeadingsRef.current;
      if (!container || headings.length === 0) return;

      const activationTop = container.getBoundingClientRect().top + 24;
      const blockElements = getQuickEditorBlockElementLookup(
        editor.domElement ?? null,
      );
      let nextActiveId = headings[0]?.id ?? null;
      for (const heading of headings) {
        const element = blockElements.get(heading.id);
        if (!element || element.getBoundingClientRect().top > activationTop)
          break;
        nextActiveId = heading.id;
      }
      updateActiveHeading(nextActiveId);
    });
  }, [editor, updateActiveHeading]);

  const refreshOutline = useCallback(() => {
    // 浮窗独立维护大纲；只有标题快照真实变化时才触发 React 更新。
    const headings = extractQuickEditorOutlineHeadings(editor.document);
    outlineDirtyRef.current = false;
    if (
      !quickEditorHeadingSnapshotsEqual(outlineHeadingsRef.current, headings)
    ) {
      outlineHeadingsRef.current = headings;
      setOutlineHeadings(headings);
    }

    const current = activeHeadingIdRef.current;
    updateActiveHeading(
      current && headings.some((heading) => heading.id === current)
        ? current
        : (headings[0]?.id ?? null),
    );
    scheduleActiveHeadingUpdate();
  }, [editor, scheduleActiveHeadingUpdate, updateActiveHeading]);

  const handleOutlineDocumentChange = useCallback(() => {
    // 抽屉关闭时只记录脏标记，避免每次输入都遍历整篇文档。
    if (!isOutlineOpenRef.current) {
      outlineDirtyRef.current = true;
      return;
    }
    refreshOutline();
  }, [refreshOutline]);

  const setOutlineVisibility = useCallback(
    (isOpen: boolean) => {
      programmaticOutlineScrollRef.current = false;
      isOutlineOpenRef.current = isOpen;
      setIsOutlineOpen(isOpen);
      if (!isOpen) {
        cancelActiveHeadingUpdate();
        return;
      }
      if (outlineDirtyRef.current) refreshOutline();
      else scheduleActiveHeadingUpdate();
    },
    [cancelActiveHeadingUpdate, refreshOutline, scheduleActiveHeadingUpdate],
  );

  const rawMatches = useMemo(
    () =>
      isFindOpen && editorMode === "source" && findQuery
        ? findTextMatches(sourceMarkdown, findQuery, findOptions)
        : [],
    [editorMode, isFindOpen, sourceMarkdown, findOptions, findQuery],
  );
  const richDoc =
    isFindOpen && editorMode === "rich" ? editor.prosemirrorState.doc : null;
  const richMatches = useMemo(
    () => (richDoc ? findRichMatches(richDoc, findQuery, findOptions) : []),
    [richDoc, findQuery, findOptions],
  );
  const matchCount =
    editorMode === "source" ? rawMatches.length : richMatches.length;

  const readCollapsedState = useCallback(async (): Promise<boolean | null> => {
    try {
      return await window.electronAPI.getQuickEditorCollapsed();
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void readCollapsedState().then((collapsed) => {
      if (cancelled) return;
      if (collapsed !== null) setIsCollapsed(collapsed);
      setIsCollapseStateReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [readCollapsedState]);

  useEffect(() => {
    const subscribe = window.electronAPI.onQuickEditorCollapsedChanged;
    if (!subscribe) return;
    return subscribe(setIsCollapsed);
  }, []);

  useEffect(() => {
    const syncAppearanceFromSettings = (event: StorageEvent) => {
      if (event.key !== "editor-storage") return;
      // 外观设置在主窗口变更后，浮窗重新读取持久化状态以同步透明度。
      void useEditorStore.persist.rehydrate();
    };
    window.addEventListener("storage", syncAppearanceFromSettings);
    return () =>
      window.removeEventListener("storage", syncAppearanceFromSettings);
  }, []);

  useEffect(() => {
    const updateMoreActionsVisibility = () => {
      setHasMoreActionsHeight(
        window.innerHeight > QUICK_EDITOR_MORE_ACTIONS_MIN_HEIGHT,
      );
    };
    window.addEventListener("resize", updateMoreActionsVisibility);
    return () =>
      window.removeEventListener("resize", updateMoreActionsVisibility);
  }, []);

  const syncDirtyState = useCallback((isDirty: boolean) => {
    dirtyRef.current = isDirty;
    const hasUnsavedUnlinkedContent = isDirty && !sourceRef.current?.filePath;
    setHasUnlinkedContent((current) =>
      current === hasUnsavedUnlinkedContent
        ? current
        : hasUnsavedUnlinkedContent,
    );
    window.electronAPI.updateDirtyState(isDirty);
  }, []);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMessage(message);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, QUICK_EDITOR_TOAST_DURATION);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const syncContentToSource = useCallback(() => {
    if (editorMode === "source") return;
    const revision = ++syncRevisionRef.current;
    // 占位区已禁止直接输入。若有早到的扩展事务，按实际的空白底稿提交，
    // 让主进程保留两个版本，不能把尚未展示的整份原文当作用户主动删除。
    if (
      lastSyncedContentRef.current === null &&
      pendingMarkdownRef.current !== null
    ) {
      lastSyncedContentRef.current = "";
      setLoadingInitial(false);
    }
    const sourceContent = lastSyncedContentRef.current;
    pendingMarkdownRef.current = null;
    const source = sourceRef.current;
    const baseline = serializedBaselineRef.current;
    if (!source) return;

    localChangeRef.current = true;
    const writing = serializeMarkdown(editor, editor.document)
      .then((serialized) => {
        if (!isCurrentRevision(revision)) {
          return;
        }

        // 与主编辑器保持一致：以加载时的序列化结果为基线，只把真实编辑映射回原始 Markdown。
        const content = resolveQuickEditorMarkdown(
          sourceContent,
          baseline,
          serialized,
        );
        serializedBaselineRef.current = serialized;
        lastSyncedContentRef.current = content;
        localChangeRef.current = false;
        if (sourceContent === null || content === sourceContent) return;
        window.electronAPI.syncQuickEditorContent({
          content,
          source,
          baseContent: sourceContent,
        });
      })
      .catch(() => {
        if (isCurrentRevision(revision))
          setSaveError("无法读取当前正文，请重试。");
      })
      .finally(() => {
        if (serializingRef.current === writing) serializingRef.current = null;
      });
    serializingRef.current = writing;
  }, [editor, editorMode, isCurrentRevision]);

  useEffect(
    () =>
      window.electronAPI.onQuickEditorSourceUpdated?.((source) => {
        // 路径变化只更新关联元数据，保留浮窗当前输入、选区和撤销历史。
        if (source.isConflictDraft) {
          setSaveError("原目录无法写入冲突副本，已转为独立草稿，请另存为。");
        } else if (source.filePath !== sourceRef.current?.filePath) {
          setSaveError(null);
          if (source.filePath)
            showToast("浮窗已关联到 " + source.filePath.split(/[\\/]/).pop());
        }
        sourceRef.current = source;
        setLinkedFilePath(source.filePath);
        setLinkedRepositoryRoot(source.repositoryRoot ?? null);
        syncDirtyState(
          hasUnsavedQuickEditorContent(
            lastSyncedContentRef.current ?? "",
            source,
          ),
        );
      }),
    [showToast, syncDirtyState],
  );

  const getCurrentEditorContent = useCallback(async () => {
    // 关闭窗口可能早于解析完成，此时持久化收到的原文，不能读空白占位或上一版正文。
    if (pendingMarkdownRef.current !== null) return pendingMarkdownRef.current;
    if (editorMode === "source") return sourceMarkdownRef.current;
    if (
      !localChangeRef.current &&
      sourceRef.current &&
      lastSyncedContentRef.current !== null
    )
      return lastSyncedContentRef.current;

    const serialized = await serializeMarkdown(editor, editor.document);
    return resolveQuickEditorMarkdown(
      lastSyncedContentRef.current,
      serializedBaselineRef.current,
      serialized,
    );
  }, [editor, editorMode]);

  useEffect(
    () =>
      window.electronAPI.onQuickEditorSaveState?.((state) => {
        if (state.filePath === sourceRef.current?.filePath)
          setSaveError(state.error);
      }),
    [],
  );

  const loadRichSnapshot = useCallback(
    async (content: string, revision: number, resetHistory: boolean) => {
      const blocks = await parseMarkdown(editor, content);
      if (!isCurrentRevision(revision)) return;
      const baseline = await serializeMarkdown(editor, blocks);
      if (!isCurrentRevision(revision)) return;

      applyingSnapshotRef.current = true;
      try {
        // 初始加载及失败后的重试不能撤回到空白占位或上一份文档。
        if (resetHistory) {
          runWithoutRichTextUndoHistory(editor, () =>
            editor.replaceBlocks(editor.document, blocks),
          );
          resetRichTextUndoHistory(editor);
        } else {
          editor.replaceBlocks(editor.document, blocks);
        }
      } finally {
        applyingSnapshotRef.current = false;
      }
      // 只有快照确实写入富文本后，才允许下次切换复用它。
      sourceModeRichSnapshotRef.current = content;
      serializedBaselineRef.current = baseline;
      lastSyncedContentRef.current = content;
      pendingMarkdownRef.current = null;
      setRichLoadFailed(false);
    },
    [editor, isCurrentRevision],
  );

  const applyIncomingContent = useCallback(
    async ({ content, source }: QuickEditorWindowContent, initial = false) => {
      const revision = ++syncRevisionRef.current;
      if (initial) setLoadingInitial(true);
      pendingMarkdownRef.current = content;
      localChangeRef.current = false;
      replacementUndoStackRef.current.clear();
      sourceMarkdownRef.current = content;
      setSourceMarkdown(content);
      sourceRef.current = source;
      setLinkedFilePath(source?.filePath ?? null);
      setLinkedRepositoryRoot(source?.repositoryRoot ?? null);
      syncDirtyState(hasUnsavedQuickEditorContent(content, source));

      try {
        await loadRichSnapshot(
          content,
          revision,
          initial || lastSyncedContentRef.current === null,
        );
      } catch {
        if (!isCurrentRevision(revision)) return false;
        // 解析、建立基线或应用失败都必须展示这次收到的原文，不能复用旧文档。
        sourceModeRichSnapshotRef.current = null;
        serializedBaselineRef.current = null;
        lastSyncedContentRef.current = content;
        setOutlineVisibility(false);
        setRichLoadFailed(true);
        setEditorMode("source");
      } finally {
        // 初始化过程中若又收到新版本，只能由最新一次加载恢复输入。
        if (isCurrentRevision(revision)) setLoadingInitial(false);
      }
      return isCurrentRevision(revision);
    },
    [isCurrentRevision, loadRichSnapshot, setOutlineVisibility, syncDirtyState],
  );

  const handleSourceChange = useCallback(
    (content: string) => {
      // 本地源码输入同样推进版本，丢弃输入前已开始解析的远端快照。
      syncRevisionRef.current += 1;
      const previousContent =
        pendingMarkdownRef.current ?? lastSyncedContentRef.current;
      pendingMarkdownRef.current = null;
      const source = sourceRef.current;
      sourceMarkdownRef.current = content;
      setSourceMarkdown(content);
      lastSyncedContentRef.current = content;
      syncDirtyState(
        source?.isConflictDraft === true || content.trim().length > 0,
      );
      if (!source || previousContent === content) return;
      window.electronAPI.syncQuickEditorContent({
        content,
        source,
        baseContent: previousContent ?? undefined,
      });
    },
    [syncDirtyState],
  );

  useEditorChange(() => {
    // 载入快照时不把文档替换当作本地输入，避免回写来源和改变未保存状态。
    if (!applyingSnapshotRef.current) {
      syncDirtyState(
        sourceRef.current?.isConflictDraft === true ||
          hasMeaningfulQuickEditorContent(
            editor.document as unknown as QuickEditorBlock[],
          ),
      );
      syncContentToSource();
    }
    // 查找直接读取可见文档，无需为独立浮窗的每次输入额外序列化 Markdown。
    if (isFindOpenRef.current) refreshFind((previous) => previous + 1);
    handleOutlineDocumentChange();
  }, editor);

  useEffect(() => {
    setActiveFindIndex(findQuery && matchCount > 0 ? 0 : -1);
  }, [
    findOptions.matchCase,
    findOptions.useRegex,
    findOptions.wholeWord,
    findQuery,
    matchCount,
  ]);

  useEffect(() => {
    setActiveFindIndex((currentIndex) => {
      if (matchCount === 0) return -1;
      if (currentIndex < 0) return 0;
      return Math.min(currentIndex, matchCount - 1);
    });
  }, [matchCount]);

  useEffect(() => {
    if (!isFindOpen || !findQuery) {
      clearEditorFindHighlights();
      return;
    }

    if (editorMode === "source") {
      clearEditorFindHighlights();
      return revealSourceMatch(
        sourceEditorRef.current,
        sourceMarkdownRef.current,
        rawMatches[activeFindIndex],
      );
    }

    let clearFallbackHighlights: () => void = () => undefined;
    const frame = window.requestAnimationFrame(() => {
      const root = editor.domElement;
      if (!root) return;
      const view = editor.prosemirrorView;
      if (view.isDestroyed || view.state.doc !== richDoc) return;
      const active = richMatches[activeFindIndex];
      const key = JSON.stringify([
        findQuery,
        findOptions,
        activeFindIndex,
        navigationRequest,
        findFocusRequestKey,
      ]);
      if (active && key !== lastFindTarget.current) {
        lastFindTarget.current = key;
        revealCodeHit(view, active);
        scrollRangeIntoView(richMatchRange(view, active));
      }
      const ranges = richMatchRanges(view, richMatches);
      clearEditorFindHighlights();
      clearFallbackHighlights = renderEditorFindHighlightFallback(
        root,
        ranges,
        activeFindIndex,
      );
    });

    return () => {
      window.cancelAnimationFrame(frame);
      clearFallbackHighlights();
    };
  }, [
    activeFindIndex,
    editor,
    editorMode,
    rawMatches,
    richMatches,
    richDoc,
    navigationRequest,
    findFocusRequestKey,
    findOptions,
    findQuery,
    isFindOpen,
  ]);

  useEffect(
    () => () => {
      clearEditorFindHighlights();
    },
    [],
  );

  const openFindWidget = useCallback(() => {
    isFindOpenRef.current = true;
    setIsFindOpen(true);
    setFindFocusRequestKey((current) => current + 1);
  }, []);

  const closeFindWidget = useCallback(() => {
    isFindOpenRef.current = false;
    setIsFindOpen(false);
    clearEditorFindHighlights();
  }, []);

  const handleKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        openFindWidget();
        return;
      }
      // 查找框内的快捷键由输入控件处理，避免 Esc 先关闭大纲或全选正文。
      if (
        event.target instanceof Element &&
        event.target.closest("[data-editor-find-ignore]")
      )
        return;
      if (event.key === "Escape" && isOutlineOpen) {
        event.preventDefault();
        event.stopPropagation();
        setOutlineVisibility(false);
        editor.focus();
        return;
      }
      if (editorMode !== "rich") return;
      if (handleRichEditorHeadingShortcut(event, editor)) return;
      handleRichEditorSelectAllShortcut(event, editor);
    },
    [editor, editorMode, isOutlineOpen, openFindWidget, setOutlineVisibility],
  );

  const handleRichEditorPointerDownCapture = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      outlineScrollTokenRef.current += 1;
      setOutlineVisibility(false);
      selectionDragPointerRef.current = {
        buttons: event.buttons,
        clientX: event.clientX,
        clientY: event.clientY,
      };
      const inlineContent = getRichEditorInlineContentFromTarget(event.target);
      if (event.button === 0 && inlineContent) {
        const rect = inlineContent.getBoundingClientRect();
        selectionDragBoundsRef.current = {
          bottom: rect.bottom,
          left: rect.left,
          top: rect.top,
        };
        selectionDragAnchorRef.current =
          editor.prosemirrorView.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          })?.pos ?? null;
        return;
      }

      selectionDragBoundsRef.current = null;
      selectionDragAnchorRef.current = null;
    },
    [editor, setOutlineVisibility],
  );

  const handleBlockDragStart = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes("blocknote/html")) return;
      blockDragAutoScrollerRef.current?.stop();
      blockDragActiveRef.current = true;
    },
    [],
  );

  const handleBlockDragEnd = useCallback(() => {
    blockDragAutoScrollerRef.current?.stop();
    blockDragActiveRef.current = false;
  }, []);

  const handleBlockDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes("blocknote/html")) return;
      blockDragAutoScrollerRef.current?.update(event.clientY);
    },
    [],
  );

  const handleBlockDragLeave = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes("blocknote/html")) return;
      const nextTarget = event.relatedTarget;
      if (
        nextTarget instanceof Node &&
        event.currentTarget.contains(nextTarget)
      ) {
        return;
      }
      blockDragAutoScrollerRef.current?.stop();
    },
    [],
  );

  const handleEditorScroll = useCallback(() => {
    scheduleActiveHeadingUpdate();
  }, [scheduleActiveHeadingUpdate]);

  const handleOutlineScrollIntent = useCallback(() => {
    // 用户主动滚动后才恢复视口跟随；文末无法顶对齐时也保留刚点击的标题。
    outlineScrollTokenRef.current += 1;
    programmaticOutlineScrollRef.current = false;
    scheduleActiveHeadingUpdate();
  }, [scheduleActiveHeadingUpdate]);

  useEffect(
    () => () => cancelActiveHeadingUpdate(),
    [cancelActiveHeadingUpdate],
  );

  useEffect(() => {
    if (editorMode !== "rich") return;

    const selectionGuardPlugin = createRichEditorSelectionDragGuardPlugin(
      () => ({
        bounds: selectionDragBoundsRef.current,
        pointer: selectionDragPointerRef.current,
      }),
    );
    registerRichEditorSelectionDragGuardPlugin(editor, selectionGuardPlugin);
    let isSelectionDragLocked = false;

    const setSelectionDragLocked = (locked: boolean) => {
      if (isSelectionDragLocked === locked) return;
      isSelectionDragLocked = locked;
      document.documentElement.classList.toggle(
        RICH_EDITOR_SELECTION_DRAG_LOCK_CLASS,
        locked,
      );
    };
    const resetSelectionDrag = () => {
      blockDragAutoScrollerRef.current?.stop();
      blockDragActiveRef.current = false;
      setSelectionDragLocked(false);
      selectionDragBoundsRef.current = null;
      selectionDragPointerRef.current = null;
      selectionDragAnchorRef.current = null;
    };
    const handleSelectionDragMouseMove = (event: MouseEvent) => {
      if (event.buttons !== 1) {
        resetSelectionDrag();
        return;
      }

      selectionDragPointerRef.current = {
        buttons: event.buttons,
        clientX: event.clientX,
        clientY: event.clientY,
      };
      const bounds = selectionDragBoundsRef.current;
      const isSameLineGutter = shouldPreventRichEditorGutterSelectionDrag(
        event.buttons,
        event.clientX,
        event.clientY,
        bounds,
      );

      if (!isSelectionDragLocked && isSameLineGutter) {
        selectionDragAnchorRef.current ??=
          editor.prosemirrorView.state.selection.anchor;
        setSelectionDragLocked(true);
      }
      if (!isSelectionDragLocked || !bounds) return;

      const view = editor.prosemirrorView;
      const anchor = selectionDragAnchorRef.current;
      const position = view.posAtCoords({
        // 同行向左越界时钳制在正文起点；进入其他行后仍按真实坐标更新，保留正常跨行拖选。
        left: isSameLineGutter ? bounds.left + 1 : event.clientX,
        top: event.clientY,
      });
      if (anchor !== null && position) {
        const nextSelection = TextSelection.between(
          view.state.doc.resolve(anchor),
          view.state.doc.resolve(position.pos),
        );
        if (!nextSelection.eq(view.state.selection)) {
          view.dispatch(view.state.tr.setSelection(nextSelection));
        }
      }

      // 进入异常区域后由 ProseMirror 接管当前拖选，避免 Chrome 原生选区与状态选区反复争抢而闪烁。
      event.preventDefault();
    };
    const handleBlockDragWheel = (event: WheelEvent) => {
      if (!blockDragActiveRef.current) return;
      scrollRichEditorDuringBlockDrag(scrollContainerRef.current, event);
    };

    document.addEventListener("mousemove", handleSelectionDragMouseMove, true);
    document.addEventListener("mouseup", resetSelectionDrag, true);
    document.addEventListener("wheel", handleBlockDragWheel, {
      capture: true,
      passive: false,
    });
    window.addEventListener("blur", resetSelectionDrag);
    document.addEventListener("dragend", resetSelectionDrag, true);
    return () => {
      document.removeEventListener(
        "mousemove",
        handleSelectionDragMouseMove,
        true,
      );
      document.removeEventListener("mouseup", resetSelectionDrag, true);
      document.removeEventListener("wheel", handleBlockDragWheel, true);
      window.removeEventListener("blur", resetSelectionDrag);
      document.removeEventListener("dragend", resetSelectionDrag, true);
      resetSelectionDrag();
      unregisterRichEditorSelectionDragGuardPlugin(
        editor,
        selectionGuardPlugin,
      );
    };
  }, [editor, editorMode]);

  const handleOutlineHeadingSelect = useCallback(
    (blockId: string) => {
      const scrollContainer = scrollContainerRef.current;
      if (!scrollContainer) return;

      // 与面板编辑器共用稳定定位，避免原生平滑滚动与编辑器选区滚动同时触发，
      // 导致 CodeMirror 在跨帧测量期间出现闪烁或虚拟行错绘。
      const scrollToken = outlineScrollTokenRef.current + 1;
      outlineScrollTokenRef.current = scrollToken;
      cancelActiveHeadingUpdate();
      if (!focusEditorOutlineBlock(editor, blockId)) return;

      const getTarget = () =>
        findQuickEditorBlockElement(editor.domElement ?? null, blockId);
      if (!getTarget()) return;

      programmaticOutlineScrollRef.current = true;
      scheduleStableEditorBlockScroll({
        container: scrollContainer,
        getTarget,
        shouldContinue: () => outlineScrollTokenRef.current === scrollToken,
      });
      updateActiveHeading(blockId);
    },
    [cancelActiveHeadingUpdate, editor, updateActiveHeading],
  );

  const stepMatch = (direction: 1 | -1) => {
    setNavigationRequest((previous) => previous + 1);
    setActiveFindIndex((current) =>
      getSteppedMatchIndex(current, matchCount, direction),
    );
  };

  const replaceMatches = (all: boolean) => {
    if (!matchCount) return;
    if (editorMode === "rich") {
      if (editor.prosemirrorState.doc !== richDoc) return;
      replaceRichMatches(
        { editor },
        all
          ? richMatches
          : richMatches.slice(activeFindIndex, activeFindIndex + 1),
        replacement,
      );
      return;
    }
    if (sourceMarkdown !== sourceMarkdownRef.current) return;
    const next = all
      ? replaceAllTextMatches(sourceMarkdown, rawMatches, replacement)
      : replaceTextMatch(
          sourceMarkdown,
          rawMatches[activeFindIndex],
          replacement,
        );
    if (next === sourceMarkdown) return;
    replacementUndoStackRef.current.push(sourceMarkdown, next);
    handleSourceChange(next);
  };

  const undoLastReplacement = () => {
    if (editorMode === "rich") {
      undoRichReplacement({ editor });
      return;
    }
    const previous = replacementUndoStackRef.current.pop(
      sourceMarkdownRef.current,
    );
    if (previous !== null) handleSourceChange(previous);
  };

  const selectAllMatches = () => {
    if (
      editorMode !== "rich" ||
      richMatches.length !== 1 ||
      editor.prosemirrorState.doc !== richDoc
    )
      return;
    const range = richMatchRange(editor.prosemirrorView, richMatches[0]);
    if (range) selectEditorFindRanges([range]);
  };

  useEffect(() => {
    const bridgeWindow = window as QuickEditorBridgeWindow;
    bridgeWindow["__getQuickEditorContent"] = getCurrentEditorContent;
    bridgeWindow["__getQuickEditorPendingChange"] = async () => {
      // 只把尚未送入主进程的本地输入交给关闭流程，干净窗口绝不序列化旧快照写盘。
      while (serializingRef.current) await serializingRef.current;
      if (!localChangeRef.current) return null;
      const revision = syncRevisionRef.current;
      const content = await getCurrentEditorContent();
      const baseContent = lastSyncedContentRef.current ?? undefined;
      if (revision === syncRevisionRef.current) {
        localChangeRef.current = false;
        lastSyncedContentRef.current = content;
      }
      return { content, baseContent };
    };
    // 模式切换只更新内容读取回调，不能清除草稿的未保存状态。

    bridgeWindow["__getNextDirtyEditor"] = async () => {
      if (!dirtyRef.current) return null;

      const content = await getCurrentEditorContent();
      if (!content.trim() && !sourceRef.current?.isConflictDraft) {
        syncDirtyState(false);
        return null;
      }

      return {
        groupId: QUICK_EDITOR_GROUP_ID,
        tabId: QUICK_EDITOR_TAB_ID,
        content,
        filePath: null,
        defaultFileName: sourceRef.current?.temporaryTitle?.trim() || undefined,
      };
    };

    bridgeWindow["__onCloseSaveSuccess"] = async (
      _groupId,
      _tabId,
      _filePath,
      savedContent,
    ) => {
      // 写盘期间若又发生编辑，继续保留脏状态并进入下一轮关闭保存检查。
      const currentContent = await getCurrentEditorContent();
      syncDirtyState(currentContent !== savedContent);
    };

    return () => {
      delete bridgeWindow["__getNextDirtyEditor"];
      delete bridgeWindow["__getQuickEditorContent"];
      delete bridgeWindow["__getQuickEditorPendingChange"];
      delete bridgeWindow["__onCloseSaveSuccess"];
    };
  }, [getCurrentEditorContent, syncDirtyState]);

  useEffect(() => {
    if (!isCollapseStateReady || isCollapsed || loadingInitial) return;
    const frame = window.requestAnimationFrame(() => {
      // 初始加载、模式切换与展开的延迟聚焦不能抢走用户刚打开的菜单或对话框。
      if (
        document.querySelector(
          '[role="menu"], [role="dialog"], [role="listbox"]',
        )
      )
        return;
      if (isFindOpenRef.current) {
        // 从标题栏切换模式或展开浮窗时，查找框仍挂载，不会自动重新取焦。
        // 仅接管留在标题栏或已卸载控件上的焦点，保留用户已选中的替换词和正文光标。
        const active = document.activeElement;
        if (
          active === document.body ||
          active?.closest(".quick-editor-window__titlebar")
        ) {
          setFindFocusRequestKey((current) => current + 1);
        }
        return;
      }
      if (editorMode === "source") sourceEditorRef.current?.focus();
      else editor.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editor, editorMode, isCollapsed, isCollapseStateReady, loadingInitial]);

  useEffect(() => {
    // StrictMode 会重新订阅，但 preload 缓存的初始消息只投递一次。
    // 仅在真正卸载后忽略异步结果，重挂载时保留仍在加载的原文及脏状态。
    mountedRef.current = true;
    if (dirtyRef.current) window.electronAPI.updateDirtyState(true);
    const unsubscribeInitial = window.electronAPI.onQuickEditorInitialContent(
      (content) => void applyIncomingContent(content, true),
    );
    const receive = async (content: QuickEditorWindowContent) => {
      if (content.recovery) {
        showToast(
          content.conflictPath
            ? "已保留 " + content.conflictPath.split(/[\\/]/).pop()
            : "另一版已保留在主窗口的“冲突副本”标签。",
        );
        if (!content.source) return;
      }
      if (content.baseContent !== undefined) {
        while (serializingRef.current) await serializingRef.current;
        const current =
          pendingMarkdownRef.current ?? lastSyncedContentRef.current;
        // 远端已在途时的本地输入会发回自己的底稿，等待主进程对该底稿的合并结果。
        if (
          !mountedRef.current ||
          localChangeRef.current ||
          current !== content.baseContent ||
          current === content.content
        )
          return;
      }
      await applyIncomingContent(content);
    };
    const unsubscribeLive = window.electronAPI.onQuickEditorContentUpdated(
      (content) => void receive(content),
    );
    return () => {
      mountedRef.current = false;
      window.electronAPI.updateDirtyState(false);
      unsubscribeInitial();
      unsubscribeLive();
    };
  }, [applyIncomingContent, showToast]);

  useEffect(() => {
    let active = true;
    if (!linkedFilePath || !linkedRepositoryRoot) {
      setIsGitRepo(false);
      return;
    }

    void window.gitAPI.detect(linkedRepositoryRoot).then((result) => {
      if (active) {
        setIsGitRepo(
          result.code === CodeResult.Success &&
            result.data?.isGitRepo === true &&
            !result.data.isSubdirectory,
        );
      }
    });

    return () => {
      active = false;
    };
  }, [linkedFilePath, linkedRepositoryRoot]);

  const handleReturnToApplication = useCallback(async () => {
    if (returnInProgressRef.current) return;
    returnInProgressRef.current = true;

    try {
      while (serializingRef.current) await serializingRef.current;
      const source = sourceRef.current;
      if (source?.filePath)
        await window.electronAPI.flushQuickEditorContent(source);
      const content = await getCurrentEditorContent();
      window.electronAPI.returnToMainWindowFromQuickEditor({
        content,
        source,
        ...(source
          ? { baseContent: lastSyncedContentRef.current ?? content }
          : {}),
      });
    } catch {
      returnInProgressRef.current = false;
      setSaveError("无法返回主窗口，请检查保存结果后重试。");
    }
  }, [getCurrentEditorContent]);

  const handleSave = useCallback(
    async (saveAs = false) => {
      let content: string;
      try {
        content = await getCurrentEditorContent();
      } catch {
        setSaveError("无法读取当前正文，请重试。");
        return;
      }
      const source = sourceRef.current;
      if (source?.filePath && !saveAs) {
        try {
          // 重试使用实时内容，包括清空文件后的空字符串。
          window.electronAPI.syncQuickEditorContent({
            source,
            content,
            baseContent: lastSyncedContentRef.current ?? content,
          });
          await window.electronAPI.flushQuickEditorContent(source);
          setSaveError(null);
        } catch (error) {
          setSaveError(
            error instanceof Error ? error.message : "保存失败，请重试",
          );
        }
        return;
      }
      if (!source?.filePath && !source?.isConflictDraft && !content.trim())
        return;

      try {
        const result = await window.electronAPI.saveQuickEditorContent(content);
        if (result.code !== CodeResult.Success || !result.data) {
          if (result.message) setSaveError(result.message);
          return;
        }
        // 先读取未关联草稿的实时内容，再安装文件基线，避免对话框期间的新输入被旧版本遮盖。
        const latest = await getCurrentEditorContent();
        sourceRef.current = result.data.source;
        lastSyncedContentRef.current = latest;
        setLinkedFilePath(result.data.filePath);
        setLinkedRepositoryRoot(result.data.source.repositoryRoot ?? null);
        setSaveError(null);
        syncDirtyState(false);
        if (latest !== content)
          window.electronAPI.syncQuickEditorContent({
            source: result.data.source,
            content: latest,
            baseContent: content,
          });
      } catch {
        setSaveError("请检查保存位置和写入权限后重试。");
      }
    },
    [getCurrentEditorContent, syncDirtyState],
  );

  const handleRevealInFileManager = useCallback(() => {
    if (!linkedFilePath) return;
    void window.electronAPI.openInExplorer(linkedFilePath);
  }, [linkedFilePath]);

  const getGitHeadContent = useCallback(
    async (
      source: NonNullable<QuickEditorWindowContent["source"]>,
    ): Promise<string | null> => {
      const relativePath = toGitRelativePath(
        source.repositoryRoot!,
        source.filePath!,
      );
      const headResult = await window.gitAPI.getFileHeadContent(
        source.repositoryRoot!,
        relativePath,
      );
      if (headResult.code === CodeResult.Success) {
        return headResult.data ?? "";
      }

      const statusResult = await window.gitAPI.getStatus(
        source.repositoryRoot!,
      );
      return statusResult.code === CodeResult.Success &&
        statusResult.data &&
        hasNoHeadVersion(statusResult.data, relativePath)
        ? ""
        : null;
    },
    [],
  );

  const handleCompare = useCallback(async () => {
    const source = sourceRef.current;
    if (!source?.filePath || !source.repositoryRoot) return;

    const content = await getCurrentEditorContent();
    const headContent = await getGitHeadContent(source);
    if (headContent === null) {
      showToast("无法读取 Git 差异");
      return;
    }
    if (areDiffContentsEqual(headContent, content)) {
      showToast(DIFF_NO_DIFF_MESSAGE);
      return;
    }

    setDiffState({
      fileName: source.filePath.split(/[\\/]/).pop() ?? "当前文件",
      newContent: content,
      oldContent: headContent,
    });
  }, [getCurrentEditorContent, getGitHeadContent, showToast]);

  useLayoutEffect(() => {
    // 重新关联文件后，旧文件的确认不能用于当前文件。
    setConfirmDiscard(null);
  }, [linkedFilePath, linkedRepositoryRoot]);

  const handleDiscard = useCallback(
    async (confirmed: DiscardKind | null) => {
      const source = sourceRef.current;
      if (!source?.filePath || !source.repositoryRoot) return;
      const revision = syncRevisionRef.current;
      const isCurrent = () =>
        isCurrentRevision(revision) && sourceRef.current === source;
      const relativePath = toGitRelativePath(
        source.repositoryRoot,
        source.filePath,
      );

      // 弹窗前和确认后各检查一次，文件若变成未跟踪状态，须重新确认删除。
      const content = await getCurrentEditorContent();
      if (!isCurrent()) return;
      const kind = await getQuickDiscardKind(
        source.repositoryRoot,
        relativePath,
        content,
      ).catch(() => null);
      if (!isCurrent()) return;
      if (kind === null) {
        showToast("无法读取 Git 更改");
        return;
      }
      if (kind === "unchanged") {
        showToast(DIFF_NO_CHANGES_MESSAGE);
        return;
      }
      if (kind !== confirmed) {
        // 菜单关闭时会异步归还焦点，避免立即打开的非模态确认框因此被关闭。
        window.setTimeout(() => {
          if (isCurrent()) setConfirmDiscard(kind);
        }, 0);
        return;
      }

      await window.electronAPI.flushQuickEditorContent(source);
      if (!isCurrent()) return;
      const result = await window.gitAPI.discardChanges(
        source.repositoryRoot,
        relativePath,
      );
      if (!isCurrent()) return;
      if (result.code !== CodeResult.Success) {
        showToast("放弃更改失败");
        return;
      }

      let restoredContent: string;
      try {
        restoredContent = await window.electronAPI.readFile(source.filePath);
      } catch {
        if (!isCurrent()) return;
        if (kind === "tracked") {
          showToast("无法读取恢复后的文件");
          return;
        }
        // 未追踪文件回滚后会被删除，浮窗转为未关联的空白草稿，不能重新同步写回。
        await applyIncomingContent({ content: "", source: null });
        return;
      }
      if (!isCurrent()) return;
      const restored = { content: restoredContent, source };
      if (await applyIncomingContent(restored)) {
        window.electronAPI.syncQuickEditorContent(restored);
      }
    },
    [
      applyIncomingContent,
      getCurrentEditorContent,
      isCurrentRevision,
      showToast,
    ],
  );

  const handleToggleEditorMode = useCallback(async () => {
    if (editorMode === "rich") {
      const revision = syncRevisionRef.current;
      const content = await getCurrentEditorContent();
      if (!isCurrentRevision(revision)) return;
      sourceMarkdownRef.current = content;
      sourceModeRichSnapshotRef.current =
        pendingMarkdownRef.current === null ? content : null;
      setSourceMarkdown(content);
      closeFindWidget();
      setOutlineVisibility(false);
      setEditorMode("source");
      return;
    }

    const revision = ++syncRevisionRef.current;
    const sourceContent = sourceMarkdownRef.current;
    // 源码未编辑时复用原富文本文档，避免仅切换模式就生成整篇替换的撤销记录。
    if (
      pendingMarkdownRef.current === null &&
      sourceContent === sourceModeRichSnapshotRef.current
    ) {
      setRichLoadFailed(false);
      setEditorMode("rich");
      return;
    }
    try {
      await loadRichSnapshot(
        sourceContent,
        revision,
        sourceModeRichSnapshotRef.current === null,
      );
      if (!isCurrentRevision(revision)) return;
      setEditorMode("rich");
    } catch {
      // 只提示当前版本的失败，重试时仍从源码输入框读取最新内容。
      if (!isCurrentRevision(revision)) return;
      setRichLoadFailed(true);
    }
  }, [
    closeFindWidget,
    isCurrentRevision,
    loadRichSnapshot,
    editorMode,
    getCurrentEditorContent,
    setOutlineVisibility,
  ]);

  const handleToggleCollapsed = useCallback(async () => {
    if (!isCollapseStateReady || isCollapseTransitioning) return;

    const nextCollapsed = !isCollapsed;
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    setCollapseTarget(nextCollapsed);
    setIsCollapseTransitioning(true);

    try {
      const collapsed = await window.electronAPI.setQuickEditorCollapsed(
        nextCollapsed,
        reduceMotion,
      );
      setIsCollapsed(collapsed);
    } catch {
      // IPC 异常后重新读取主进程状态，避免图标与原生窗口尺寸失去同步。
      const collapsed = await readCollapsedState();
      if (collapsed !== null) setIsCollapsed(collapsed);
    } finally {
      setCollapseTarget(null);
      setIsCollapseTransitioning(false);
    }
  }, [
    isCollapsed,
    isCollapseStateReady,
    isCollapseTransitioning,
    readCollapsedState,
  ]);

  const editorIsHidden = isCollapsed || collapseTarget === true;
  const discardFileName = linkedFilePath?.split(/[\\/]/).pop() ?? "当前文件";
  const showMoreActions = !editorIsHidden && hasMoreActionsHeight;
  const revealInFileManagerLabel = getRevealInFileManagerLabel(
    window.electronAPI?.getPlatform?.(),
  );

  useEffect(() => {
    if (editorIsHidden) setOutlineVisibility(false);
  }, [editorIsHidden, setOutlineVisibility]);

  return (
    <div
      className="quick-editor-window"
      data-collapsed={editorIsHidden ? "true" : "false"}
      data-quick-editor-window="true"
      onKeyDownCapture={loadingInitial ? undefined : handleKeyDownCapture}
    >
      <header className="quick-editor-window__titlebar">
        <div className="quick-editor-window__actions quick-editor-window__actions--left">
          <button
            aria-label={isCollapsed ? "展开编辑器" : "折叠编辑器"}
            className="quick-editor-window__action quick-editor-window__action--collapse"
            disabled={!isCollapseStateReady || isCollapseTransitioning}
            title={isCollapsed ? "展开编辑器" : "折叠编辑器"}
            type="button"
            onClick={() => void handleToggleCollapsed()}
          >
            {isCollapsed ? (
              <ChevronDown aria-hidden="true" size={15} />
            ) : (
              <ChevronUp aria-hidden="true" size={15} />
            )}
          </button>
        </div>
        <div
          className="quick-editor-window__drag-region"
          title={linkedFilePath ?? undefined}
        >
          {linkedFilePath ? discardFileName : null}
        </div>
        <div className="quick-editor-window__actions quick-editor-window__actions--right">
          {!showMoreActions ? (
            <button
              aria-label="关闭浮动窗口"
              className="quick-editor-window__action quick-editor-window__action--close"
              title="关闭浮动窗口"
              type="button"
              onClick={() => window.electronAPI.closeQuickEditorWindow()}
            >
              <X aria-hidden="true" size={15} />
            </button>
          ) : (
            <QuickEditorActionsMenu
              isLoading={loadingInitial}
              isOutlineOpen={isOutlineOpen}
              isOutlineDisabled={editorIsHidden || editorMode === "source"}
              isSourceMode={editorMode === "source"}
              onToggleEditorMode={() => void handleToggleEditorMode()}
              onToggleOutline={() =>
                setOutlineVisibility(!isOutlineOpenRef.current)
              }
              onNewWindow={() => window.electronAPI.createQuickEditorWindow()}
              onSave={
                hasUnlinkedContent && !linkedFilePath
                  ? () => void handleSave()
                  : undefined
              }
              onReturnToApplication={() => void handleReturnToApplication()}
              onRevealInFileManager={
                linkedFilePath ? handleRevealInFileManager : undefined
              }
              revealInFileManagerLabel={
                linkedFilePath ? revealInFileManagerLabel : undefined
              }
              onCompare={isGitRepo ? () => void handleCompare() : undefined}
              onDiscard={isGitRepo ? () => void handleDiscard(null) : undefined}
              onCloseWindow={() => window.electronAPI.closeQuickEditorWindow()}
            />
          )}
        </div>
      </header>
      {(saveError || richLoadFailed) && !editorIsHidden ? (
        <div className="max-h-[35%] shrink-0 overflow-y-auto overscroll-contain bg-[var(--bg-secondary)] text-xs text-[var(--text-primary)]">
          {saveError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 px-2 py-1"
            >
              <span className="min-w-0 flex-[1_1_10rem] select-text [overflow-wrap:anywhere]">
                保存失败，内容仍保留在窗口中。{saveError}
              </span>
              <button
                type="button"
                className="max-w-full rounded px-2 py-1 hover:bg-[var(--hover-bg)] focus-visible:outline focus-visible:outline-2"
                onClick={() => void handleSave()}
              >
                {linkedFilePath ? "重试保存" : "另存为"}
              </button>
              {linkedFilePath && (
                <button
                  type="button"
                  className="rounded px-2 py-1 hover:bg-[var(--hover-bg)]"
                  onClick={() => void handleSave(true)}
                >
                  另存为
                </button>
              )}
            </div>
          ) : null}
          {richLoadFailed ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 px-2 py-1"
            >
              <span className="min-w-0 flex-[1_1_10rem] select-text [overflow-wrap:anywhere]">
                富文本加载失败，已保留 Markdown 源码。
              </span>
              <button
                type="button"
                className="max-w-full rounded px-2 py-1 hover:bg-[var(--hover-bg)] focus-visible:outline focus-visible:outline-2"
                onClick={() => void handleToggleEditorMode()}
              >
                重试富文本
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <main
        aria-hidden={editorIsHidden || undefined}
        aria-label="快速编辑器"
        className="quick-editor-window__editor"
      >
        {loadingInitial && (
          <div
            role="status"
            className="absolute inset-0 flex items-center justify-center text-sm text-[var(--text-muted)]"
          >
            正在加载笔记…
          </div>
        )}
        <FindWidget
          isOpen={isFindOpen}
          focusRequestKey={findFocusRequestKey}
          isReplaceOpen={isReplaceOpen}
          query={findQuery}
          replacement={replacement}
          activeIndex={activeFindIndex}
          matchCount={matchCount}
          options={findOptions}
          onQueryChange={setFindQuery}
          onReplacementChange={setReplacement}
          onStep={stepMatch}
          onClose={() => {
            closeFindWidget();
            const target = sourceEditorRef.current ?? editor.domElement;
            target?.focus({ preventScroll: true });
          }}
          onToggleReplace={() => setIsReplaceOpen((current) => !current)}
          onOptionsChange={setFindOptions}
          onReplaceCurrent={() => replaceMatches(false)}
          onReplaceAll={() => replaceMatches(true)}
          onSelectAllMatches={selectAllMatches}
          canSelectAllMatches={editorMode === "rich" && matchCount === 1}
          onUndoReplace={undoLastReplacement}
        />
        {editorMode === "rich" ? (
          <div
            ref={scrollContainerRef}
            aria-busy={loadingInitial}
            // 在容器阻断输入，切换 BlockNote 的 editable 会重新挂载视图并触发更新。
            inert={loadingInitial}
            style={{ visibility: loadingInitial ? "hidden" : undefined }}
            className="quick-editor-window__scroll"
            onPasteCapture={handleRichEditorPasteCapture}
            onPointerDownCapture={handleRichEditorPointerDownCapture}
            onDragStart={handleBlockDragStart}
            onDragEnd={handleBlockDragEnd}
            onDragOverCapture={handleBlockDragOver}
            onDragLeaveCapture={handleBlockDragLeave}
            onDropCapture={handleBlockDragEnd}
            onScroll={handleEditorScroll}
            onWheelCapture={handleOutlineScrollIntent}
            onTouchStartCapture={handleOutlineScrollIntent}
            onKeyDownCapture={(event) => {
              if (
                [
                  "ArrowUp",
                  "ArrowDown",
                  "PageUp",
                  "PageDown",
                  "Home",
                  "End",
                  " ",
                ].includes(event.key)
              )
                handleOutlineScrollIntent();
            }}
          >
            <MarkdownHeader source={sourceMarkdown} />
            <BlockNoteView
              {...richEditorDefaultUIProps}
              editor={editor}
              formattingToolbar={false}
              theme={isDark ? "dark" : "light"}
              spellCheck={false}
              style={{
                fontSize: `${appearance.fontSize}px`,
                lineHeight: appearance.lineHeight,
                // 透明度只作用于快速编辑器的富文本内容，不影响窗口操作区和大纲。
                opacity: appearance.opacity / 100,
              }}
            >
              <EditorFormattingToolbar />
              <EditorSideMenuController />
              <RichEditorSlashMenuController />
            </BlockNoteView>
          </div>
        ) : (
          <div className="quick-editor-window__scroll relative">
            <MarkdownSourceEditor
              ref={sourceEditorRef}
              fontFamily={appearance.codeFont}
              fontSize={appearance.fontSize}
              lineHeight={appearance.lineHeight}
              style={{ backgroundColor: "transparent" }}
              value={sourceMarkdown}
              onChange={handleSourceChange}
              onScrollTopChange={NOOP}
            />
          </div>
        )}
        {isOutlineOpen && !editorIsHidden ? (
          <QuickEditorOutline
            headings={outlineHeadings}
            activeHeadingId={activeHeadingId}
            resetKey={linkedFilePath}
            onHeadingSelect={handleOutlineHeadingSelect}
          />
        ) : null}
      </main>
      <ConfirmDialog
        open={confirmDiscard !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmDiscard(null);
        }}
        title="确认放弃更改"
        description={
          confirmDiscard === "untracked"
            ? `"${discardFileName}" 是未跟踪文件，放弃更改将删除该文件。确定要删除吗？`
            : `确定要放弃 "${discardFileName}" 的更改吗？`
        }
        variant="warning"
        confirmText="确定"
        onConfirm={() => void handleDiscard(confirmDiscard)}
      />
      {diffState ? (
        <QuickEditorDiffDialog
          diff={diffState}
          onOpenChange={(open) => {
            if (!open) setDiffState(null);
          }}
        />
      ) : null}
      {toastMessage ? (
        <div
          aria-live="polite"
          className="app-toast pointer-events-none fixed left-1/2 top-14 z-[100] flex w-[calc(100vw-24px)] max-w-[320px] items-center gap-2 rounded-lg px-2.5 py-2 text-sm"
          role="status"
        >
          <span className="app-toast__icon flex h-5 w-5 shrink-0 items-center justify-center">
            <Info aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
          </span>
          <span className="min-w-0 flex-1 break-words leading-5">
            {toastMessage}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function QuickEditorDiffDialog({
  diff,
  onOpenChange,
}: {
  diff: QuickEditorDiffState;
  onOpenChange: (open: boolean) => void;
}) {
  const { contentRef, dragHandleProps, resizeHandleProps } = useResizableDialog(
    {
      isOpen: true,
      minWidth: 360,
      minHeight: 240,
      viewportMargin: 8,
    },
  );

  return (
    <Dialog.Root modal={false} open onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        showCloseButton={false}
        overlayStyle={{ backgroundColor: "transparent" }}
        className="h-[min(74vh,520px)] w-[min(92vw,820px)] max-w-none flex-col gap-0 overflow-hidden p-0"
        style={{
          display: "flex",
          backgroundColor: "var(--bg-primary)",
          border: "1px solid var(--border-color)",
          borderRadius: "8px",
          boxShadow: "0 10px 28px rgba(0, 0, 0, 0.24)",
          color: "var(--text-primary)",
        }}
      >
        <div
          {...dragHandleProps}
          className="flex h-11 shrink-0 cursor-move select-none items-center justify-between border-b border-[var(--border-color)] px-3"
        >
          <Dialog.Title className="min-w-0 truncate text-sm font-medium">
            {diff.fileName}差异
          </Dialog.Title>
          <Dialog.Close
            aria-label="关闭差异"
            onPointerDown={(event) => event.stopPropagation()}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--hover-bg)] hover:text-[var(--text-primary)]"
          >
            <X aria-hidden="true" size={16} />
          </Dialog.Close>
        </div>
        <div className="min-h-0 flex-1">
          {diff ? (
            <DiffViewer
              oldContent={diff.oldContent}
              newContent={diff.newContent}
              fileName={diff.fileName}
              oldTitle={`${diff.fileName} (HEAD)`}
              newTitle={`${diff.fileName} (编辑器)`}
              reserveDialogResizeHandleSpace
            />
          ) : null}
        </div>
        <DialogResizeHandles resizeHandleProps={resizeHandleProps} />
      </DialogContent>
    </Dialog.Root>
  );
}
