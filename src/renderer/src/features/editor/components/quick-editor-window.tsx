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
  markdownEquals,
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
  return preserveMarkdownSource(source, baseline, serialized);
}

function hasUnsavedQuickEditorContent(
  content: string,
  source: QuickEditorWindowContent["source"],
): boolean {
  return !source?.filePath && content.trim().length > 0;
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
  const lastSyncedContentRef = useRef<string | null>(null);
  const serializedBaselineRef = useRef<string | null>(null);
  const syncRevisionRef = useRef(0);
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
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  blockDragAutoScrollerRef.current ??= createRichEditorBlockDragAutoScroller(
    () => scrollContainerRef.current,
  );
  const [diffState, setDiffState] = useState<QuickEditorDiffState | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<EditorMode>("rich");
  const [richLoadFailed, setRichLoadFailed] = useState(false);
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
    const source = sourceRef.current;
    const sourceContent = lastSyncedContentRef.current;
    const baseline = serializedBaselineRef.current;
    if (!source) return;

    const revision = ++syncRevisionRef.current;
    void serializeMarkdown(editor, editor.document).then((serialized) => {
      if (revision !== syncRevisionRef.current) {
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
      if (!source || sourceContent === null) return;
      if (markdownEquals(content, sourceContent)) return;

      window.electronAPI.syncQuickEditorContent({ content, source });
    });
  }, [editor, editorMode]);

  useEffect(
    () =>
      window.electronAPI.onQuickEditorSourceUpdated?.((source) => {
        // 路径变化只更新关联元数据，保留浮窗当前输入、选区和撤销历史。
        sourceRef.current = source;
        setLinkedFilePath(source.filePath);
        setLinkedRepositoryRoot(source.repositoryRoot ?? null);
      }),
    [],
  );

  const getCurrentEditorContent = useCallback(async () => {
    if (editorMode === "source") return sourceMarkdownRef.current;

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

  const applyRestoredContent = useCallback(
    async (content: string, source: QuickEditorWindowContent["source"]) => {
      const revision = ++syncRevisionRef.current;
      const blocks = await parseMarkdown(editor, content);
      const baseline = await serializeMarkdown(editor, blocks);
      if (revision !== syncRevisionRef.current) return;

      sourceRef.current = source;
      setLinkedFilePath(source?.filePath ?? null);
      setLinkedRepositoryRoot(source?.repositoryRoot ?? null);
      lastSyncedContentRef.current = content;
      serializedBaselineRef.current = baseline;
      replacementUndoStackRef.current.clear();
      sourceMarkdownRef.current = content;
      sourceModeRichSnapshotRef.current = content;
      setSourceMarkdown(content);
      editor.replaceBlocks(editor.document, blocks);
      syncDirtyState(hasUnsavedQuickEditorContent(content, source));
    },
    [editor, syncDirtyState],
  );

  const handleSourceChange = useCallback(
    (content: string) => {
      // 本地源码输入同样推进版本，丢弃输入前已开始解析的远端快照。
      syncRevisionRef.current += 1;
      const previousContent = lastSyncedContentRef.current;
      const source = sourceRef.current;
      sourceMarkdownRef.current = content;
      setSourceMarkdown(content);
      lastSyncedContentRef.current = content;
      syncDirtyState(content.trim().length > 0);
      if (!source || previousContent === content) return;
      window.electronAPI.syncQuickEditorContent({ content, source });
    },
    [syncDirtyState],
  );

  useEditorChange(() => {
    syncDirtyState(
      hasMeaningfulQuickEditorContent(
        editor.document as unknown as QuickEditorBlock[],
      ),
    );
    // 查找直接读取可见文档，无需为独立浮窗的每次输入额外序列化 Markdown。
    if (isFindOpenRef.current) refreshFind((previous) => previous + 1);
    syncContentToSource();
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
    bridgeWindow.__getQuickEditorContent = getCurrentEditorContent;
    // 模式切换只更新内容读取回调，不能清除草稿的未保存状态。

    bridgeWindow["__getNextDirtyEditor"] = async () => {
      if (!dirtyRef.current) return null;

      const content = await getCurrentEditorContent();
      if (!content.trim()) {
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
      delete bridgeWindow.__getQuickEditorContent;
      delete bridgeWindow["__onCloseSaveSuccess"];
    };
  }, [getCurrentEditorContent, syncDirtyState]);

  useEffect(() => {
    return () => window.electronAPI.updateDirtyState(false);
  }, []);

  useEffect(() => {
    if (!isCollapseStateReady || isCollapsed) return;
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
  }, [editor, editorMode, isCollapsed, isCollapseStateReady]);

  useEffect(() => {
    let cancelled = false;

    // 标签页打开的浮窗需要在编辑器就绪后解析初始 Markdown 快照。
    const applyInitialContent = async (
      initialContent: QuickEditorWindowContent,
    ) => {
      if (cancelled) return;
      const revision = ++syncRevisionRef.current;
      try {
        const blocks = await parseMarkdown(editor, initialContent.content);
        const baseline = await serializeMarkdown(editor, blocks);
        if (cancelled || revision !== syncRevisionRef.current) return;

        sourceRef.current = initialContent.source;
        setLinkedFilePath(initialContent.source?.filePath ?? null);
        setLinkedRepositoryRoot(initialContent.source?.repositoryRoot ?? null);
        lastSyncedContentRef.current = initialContent.content;
        serializedBaselineRef.current = baseline;
        replacementUndoStackRef.current.clear();
        sourceMarkdownRef.current = initialContent.content;
        sourceModeRichSnapshotRef.current = initialContent.content;
        setSourceMarkdown(initialContent.content);
        // 打开文档只建立初始基线，不能撤回到空白占位或上一次浮窗的文档。
        runWithoutRichTextUndoHistory(editor, () =>
          editor.replaceBlocks(editor.document, blocks),
        );
        resetRichTextUndoHistory(editor);
        // 未命名标签虽有关联来源，但没有可落盘路径，关闭时仍需进入保存确认。
        syncDirtyState(
          hasUnsavedQuickEditorContent(
            initialContent.content,
            initialContent.source,
          ),
        );
      } catch {
        // Markdown 解析失败时保留空白编辑器，避免浮窗初始化中断。
      }
    };

    const unsubscribe = window.electronAPI.onQuickEditorInitialContent(
      (initialContent) => {
        void applyInitialContent(initialContent);
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [editor, syncDirtyState]);

  useEffect(() => {
    let active = true;
    if (!linkedFilePath || !linkedRepositoryRoot) {
      setIsGitRepo(false);
      return;
    }

    void window.gitAPI.detect(linkedRepositoryRoot).then((result) => {
      if (active) {
        setIsGitRepo(
          result.code === CodeResult.Success && result.data?.isGitRepo === true,
        );
      }
    });

    return () => {
      active = false;
    };
  }, [linkedFilePath, linkedRepositoryRoot]);

  useEffect(() => {
    let cancelled = false;
    const applyLiveContent = async (content: QuickEditorWindowContent) => {
      if (cancelled) return;
      const revision = ++syncRevisionRef.current;
      try {
        const blocks = await parseMarkdown(editor, content.content);
        const baseline = await serializeMarkdown(editor, blocks);
        if (cancelled || revision !== syncRevisionRef.current) return;

        sourceRef.current = content.source;
        setLinkedFilePath(content.source?.filePath ?? null);
        setLinkedRepositoryRoot(content.source?.repositoryRoot ?? null);
        lastSyncedContentRef.current = content.content;
        serializedBaselineRef.current = baseline;
        replacementUndoStackRef.current.clear();
        sourceMarkdownRef.current = content.content;
        sourceModeRichSnapshotRef.current = content.content;
        setSourceMarkdown(content.content);
        editor.replaceBlocks(editor.document, blocks);
        syncDirtyState(
          hasUnsavedQuickEditorContent(content.content, content.source),
        );
      } catch {
        // Markdown 解析失败时保留当前编辑器，避免实时同步中断。
      }
    };
    const unsubscribe = window.electronAPI.onQuickEditorContentUpdated(
      (content) => {
        void applyLiveContent(content);
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [editor, syncDirtyState]);

  const handleReturnToApplication = useCallback(async () => {
    if (returnInProgressRef.current) return;
    returnInProgressRef.current = true;

    try {
      const content = await getCurrentEditorContent();
      window.electronAPI.returnToMainWindowFromQuickEditor({
        content,
        source: sourceRef.current,
      });
    } catch {
      returnInProgressRef.current = false;
    }
  }, [getCurrentEditorContent]);

  const handleSave = useCallback(async () => {
    const content = await getCurrentEditorContent();
    const source = sourceRef.current;
    if (source?.filePath) {
      try {
        // 重试使用实时内容，包括清空文件后的空字符串。
        window.electronAPI.syncQuickEditorContent({ source, content });
        await window.electronAPI.flushQuickEditorContent(source);
        setSaveError(null);
      } catch (error) {
        setSaveError(
          error instanceof Error ? error.message : "保存失败，请重试",
        );
      }
      return;
    }
    if (!content.trim()) return;

    const result = await window.electronAPI.saveQuickEditorContent(content);
    if (result.code !== CodeResult.Success || !result.data) return;

    // 保存路径由主进程的系统对话框产生；成功后立即切换为真实文件来源。
    sourceRef.current = result.data.source;
    setLinkedFilePath(result.data.filePath);
    setLinkedRepositoryRoot(result.data.source.repositoryRoot ?? null);
    syncDirtyState(false);
  }, [getCurrentEditorContent, syncDirtyState]);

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

  const handleDiscard = useCallback(async () => {
    const source = sourceRef.current;
    if (!source?.filePath || !source.repositoryRoot) return;

    const content = await getCurrentEditorContent();
    const headContent = await getGitHeadContent(source);
    if (headContent === null) {
      showToast("无法读取 Git 更改");
      return;
    }
    if (areDiffContentsEqual(headContent, content)) {
      showToast(DIFF_NO_CHANGES_MESSAGE);
      return;
    }

    await window.electronAPI.flushQuickEditorContent(source);
    const result = await window.gitAPI.discardChanges(
      source.repositoryRoot,
      toGitRelativePath(source.repositoryRoot, source.filePath),
    );
    if (result.code !== CodeResult.Success) {
      showToast("放弃更改失败");
      return;
    }

    try {
      const restoredContent = await window.electronAPI.readFile(
        source.filePath,
      );
      await applyRestoredContent(restoredContent, source);
      window.electronAPI.syncQuickEditorContent({
        content: restoredContent,
        source,
      });
    } catch {
      // 未追踪文件回滚后会被删除，浮窗转为未关联的空白草稿，不能重新同步写回。
      await applyRestoredContent("", null);
    }
  }, [
    applyRestoredContent,
    getCurrentEditorContent,
    getGitHeadContent,
    showToast,
  ]);

  const handleToggleEditorMode = useCallback(async () => {
    if (editorMode === "rich") {
      const content = await getCurrentEditorContent();
      sourceMarkdownRef.current = content;
      sourceModeRichSnapshotRef.current = content;
      setSourceMarkdown(content);
      closeFindWidget();
      setOutlineVisibility(false);
      setEditorMode("source");
      return;
    }

    const revision = ++syncRevisionRef.current;
    const sourceContent = sourceMarkdownRef.current;
    // 源码未编辑时复用原富文本文档，避免仅切换模式就生成整篇替换的撤销记录。
    if (sourceContent === sourceModeRichSnapshotRef.current) {
      setRichLoadFailed(false);
      setEditorMode("rich");
      return;
    }
    try {
      const blocks = await parseMarkdown(editor, sourceContent);
      const baseline = await serializeMarkdown(editor, blocks);
      if (revision !== syncRevisionRef.current) return;

      lastSyncedContentRef.current = sourceContent;
      serializedBaselineRef.current = baseline;
      editor.replaceBlocks(editor.document, blocks);
      setRichLoadFailed(false);
      setEditorMode("rich");
    } catch {
      // 只提示当前版本的失败，重试时仍从源码输入框读取最新内容。
      if (revision !== syncRevisionRef.current) return;
      setRichLoadFailed(true);
    }
  }, [
    closeFindWidget,
    editor,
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
      onKeyDownCapture={handleKeyDownCapture}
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
        <div className="quick-editor-window__drag-region" aria-hidden="true" />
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
              onDiscard={isGitRepo ? () => setConfirmDiscard(true) : undefined}
              onCloseWindow={() => window.electronAPI.closeQuickEditorWindow()}
            />
          )}
        </div>
      </header>
      {saveError ? (
        <div
          role="alert"
          className="flex flex-shrink-0 items-center gap-2 px-3 py-2 text-xs text-[var(--text-primary)] bg-[var(--bg-secondary)]"
        >
          <span className="min-w-0 flex-1 break-words">
            保存失败，内容仍保留在窗口中。{saveError}
          </span>
          <button
            type="button"
            className="rounded px-2 py-1 focus-visible:outline focus-visible:outline-2"
            onClick={() => void handleSave()}
          >
            重试保存
          </button>
        </div>
      ) : null}

      {richLoadFailed && !editorIsHidden ? (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 bg-[var(--bg-secondary)] px-3 py-2 text-xs text-[var(--text-primary)]"
        >
          <span className="min-w-0 flex-1 break-words">
            富文本加载失败，已保留 Markdown 源码。
          </span>
          <button
            type="button"
            className="shrink-0 rounded px-2 py-1 hover:bg-[var(--hover-bg)] focus-visible:outline focus-visible:outline-2"
            onClick={() => void handleToggleEditorMode()}
          >
            重试富文本
          </button>
        </div>
      ) : null}

      <main
        aria-hidden={editorIsHidden || undefined}
        aria-label="快速编辑器"
        className="quick-editor-window__editor"
      >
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
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="确认放弃更改"
        description={`确定要放弃 "${linkedFilePath?.split(/[\\/]/).pop() ?? "当前文件"}" 的更改吗？`}
        variant="warning"
        confirmText="确定"
        onConfirm={() => void handleDiscard()}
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
