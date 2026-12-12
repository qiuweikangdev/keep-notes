import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { useElectron } from "@/hooks/use-electron";
import { useEditorStore } from "@/store/editor.store";
import {
  backgroundEditorSaveCoordinator,
  editorCache,
  editorSaveCoordinator,
  flushEditorChange,
  richDocumentSessionManager,
  subscribeToEditorFile,
} from "../lib/editor-runtime";
import { selectEditorWorkspaceSignature } from "../lib/editor-view-selectors";
import {
  shouldApplyExternalFileChange,
  shouldDeferExternalFileChange,
} from "../lib/editor-external-change";
import { getEditorDocumentPath } from "../lib/editor-document-path";
import { normalizeRichDocumentPath } from "../lib/rich-document-surface-registry";
import {
  findTextMatches,
  getSteppedMatchIndex,
  replaceAllTextMatches,
  replaceTextMatch,
  type FindTextOptions,
} from "../lib/find-in-file";
import {
  clearEditorFindHighlights,
  collectEditorFindRanges,
  renderEditorFindHighlightFallback,
  selectEditorFindRanges,
  scrollRangeIntoView,
} from "../lib/editor-find-highlights";
import { editorFindController } from "../lib/editor-find-controller";
import { EditorReplacementHistory } from "../lib/editor-replacement-history";
import type { RichBlockNoteRuntime } from "./blocknote-editor";
import {
  findRichMatches,
  replaceRichMatches,
  revealCodeHit,
  richMatchRange,
  undoRichReplacement,
} from "../lib/rich-find";
import { useSplitSourceEdit } from "../lib/use-split-source-edit";
import { sourceToTextarea } from "../lib/source-line-endings";
import { revealSourceSelection } from "../lib/source-find-highlight";
import { EditorStateView } from "./editor-state-view";
import { FindWidget } from "./find-widget";
import { MarkdownSourceEditor } from "./markdown-source-editor";
import { RichDocumentPane } from "./rich-document-pane";

function takeOverSourceDocument(path: string): void {
  // 源码写入成为唯一真值前，先废弃旧富文本的后台任务和在途序列化版本。
  backgroundEditorSaveCoordinator.cancel(path);
  richDocumentSessionManager.discardPendingChange(path);
}

export function EditorWorkspace({
  groupId,
  tabId,
}: {
  groupId: string;
  tabId: string;
}) {
  const editorRootRef = useRef<HTMLDivElement>(null);
  const lastFindQueryRef = useRef<string | null>(null);
  const findScrollTargetRef = useRef<string | null>(null);
  const sourceEditorRef = useRef<HTMLTextAreaElement>(null);
  const replacementUndoStacksRef = useRef(
    new Map<string, EditorReplacementHistory>(),
  );
  const [isFindOpen, setIsFindOpen] = useState(false);
  const [findFocusRequestKey, setFindFocusRequestKey] = useState(0);
  const [isReplaceOpen, setIsReplaceOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [findOptions, setFindOptions] = useState<FindTextOptions>({});
  const [activeFindIndex, setActiveFindIndex] = useState(-1);
  const [navigationRequest, setNavigationRequest] = useState(0);
  useEditorStore(selectEditorWorkspaceSignature(groupId, tabId));
  const tab = useEditorStore
    .getState()
    .panelGroups.find((group) => group.id === groupId)
    ?.tabs.find((item) => item.id === tabId);
  const tabFilePath = tab?.filePath ?? null;
  const tabMode = tab?.mode ?? "rich";
  // 源码直接订阅原字符串，滚动时无需重新拼接整份文档计算签名。
  const findContent = useEditorStore((state) =>
    tabMode === "source"
      ? state.panelGroups
          .find((group) => group.id === groupId)
          ?.tabs.find((item) => item.id === tabId)?.content
      : undefined,
  );
  const tabContent = findContent ?? tab?.content ?? "";
  const tabParseErrorMessage = tab?.parseErrorMessage ?? null;
  const tabScrollTop = tab?.scrollTop ?? 0;
  const tabResetKey = tab
    ? (tab.pendingFilePath ?? tab.filePath ?? tab.id)
    : null;
  const tabDocumentPath = tab ? getEditorDocumentPath(tab) : null;
  const getCurrentTab = useCallback(
    () =>
      useEditorStore
        .getState()
        .panelGroups.find((item) => item.id === groupId)
        ?.tabs.find((item) => item.id === tabId),
    [groupId, tabId],
  );
  const setTabContent = useEditorStore((state) => state.setTabContent);
  const setTabScrollTop = useEditorStore((state) => state.setTabScrollTop);
  const syncFileContent = useEditorStore((state) => state.syncFileContent);
  const appearance = useEditorStore((state) => state.appearance);
  const { openFile } = useElectron();

  const [liveDocumentRevision, setLiveDocumentRevision] = useState(0);
  const [richMatchCount, setRichMatchCount] = useState<number | null>(null);
  useEffect(() => {
    if (!isFindOpen || tabMode !== "rich" || !tabDocumentPath) return;
    let unsubscribeDocument: (() => void) | undefined;
    const bindRuntime = () => {
      unsubscribeDocument?.();
      const runtime = richDocumentSessionManager.getRuntime(tabDocumentPath);
      unsubscribeDocument = runtime?.subscribeDocument?.(() => {
        setLiveDocumentRevision((revision) => revision + 1);
      });
      setLiveDocumentRevision((revision) => revision + 1);
    };
    const unsubscribeRuntime = richDocumentSessionManager.subscribeRuntime(
      tabDocumentPath,
      bindRuntime,
    );
    bindRuntime();
    return () => {
      unsubscribeRuntime();
      unsubscribeDocument?.();
    };
  }, [isFindOpen, tabDocumentPath, tabMode]);

  const rawMatches = useMemo(
    () =>
      isFindOpen && tabMode === "source" && findQuery
        ? findTextMatches(tabContent, findQuery, findOptions)
        : [],
    [findOptions, findQuery, tabContent, isFindOpen, tabMode],
  );

  const richRuntime =
    isFindOpen && tabMode === "rich" && tabDocumentPath
      ? (richDocumentSessionManager.getRuntime(
          tabDocumentPath,
        ) as RichBlockNoteRuntime | null)
      : null;
  const richDoc = richRuntime?.editor?.prosemirrorState.doc;
  const richMatches = useMemo(
    () => (richDoc ? findRichMatches(richDoc, findQuery, findOptions) : []),
    [richDoc, findQuery, findOptions],
  );
  const matchCount =
    tabMode === "rich"
      ? richDoc
        ? richMatches.length
        : (richMatchCount ?? 0)
      : rawMatches.length;

  useEffect(() => {
    if (!tabFilePath || tabMode !== "source") return;
    const path = tabFilePath;
    return subscribeToEditorFile(path, (content) => {
      const state = useEditorStore.getState();
      const currentTab = state.panelGroups
        .find((item) => item.id === groupId)
        ?.tabs.find((item) => item.id === tabId);
      if (!currentTab) return;
      if (
        currentTab.pendingFilePath &&
        normalizeRichDocumentPath(currentTab.pendingFilePath) !==
          normalizeRichDocumentPath(path)
      ) {
        // 新文件尚在加载时忽略旧路径事件，避免旧监听清除 pendingFilePath。
        return;
      }
      const shouldSynchronizeOtherTabs = shouldApplyExternalFileChange(
        currentTab.content,
        content,
      );
      if (
        shouldDeferExternalFileChange(
          currentTab.content,
          content,
          currentTab.isDirty,
        )
      ) {
        return;
      }
      editorCache.setContent(path, content);
      // 同路径外部刷新保留视口，但沿用原有加载完成语义清理保存与解析状态。
      state.completeTabLoad(groupId, tabId, path, content, {
        preserveScrollTop: true,
      });
      // 富文本优先监听可能已经同步过内容；此时不要再次提升其他标签的 reloadKey。
      if (shouldSynchronizeOtherTabs) {
        state.syncExternalFileContent(path, content, tabId);
      }
    });
  }, [groupId, tabFilePath, tabId, tabMode]);

  useEffect(() => {
    const queryKey = JSON.stringify([
      findOptions.matchCase,
      findOptions.useRegex,
      findOptions.wholeWord,
      findQuery,
      tabId,
      tabDocumentPath,
    ]);
    const queryChanged = lastFindQueryRef.current !== queryKey;
    lastFindQueryRef.current = queryKey;
    setActiveFindIndex((currentIndex) => {
      if (!findQuery || matchCount === 0) return -1;
      if (queryChanged || currentIndex < 0) return 0;
      return Math.min(currentIndex, matchCount - 1);
    });
  }, [
    findOptions.matchCase,
    findOptions.useRegex,
    findOptions.wholeWord,
    findQuery,
    matchCount,
    tabId,
    tabDocumentPath,
  ]);

  useEffect(() => {
    if (!isFindOpen || !findQuery || tabMode !== "rich") {
      clearEditorFindHighlights();
      findScrollTargetRef.current = null;
      setRichMatchCount(null);
      return;
    }

    let clearFallbackHighlights: () => void = () => undefined;
    const frame = requestAnimationFrame(() => {
      // 完整富文本表面常驻 body，并通过 transform 移动到当前 pane；搜索必须读取真实表面而非 pane 内的预览副本。
      const root = richRuntime?.surface;
      if (!root) return;
      const view = richRuntime.editor?.prosemirrorView;
      if (view && view.state.doc !== richDoc) return;
      // 正文更新只刷新高亮；用户修改查询或切换匹配项时才移动视口。
      const scrollTarget = JSON.stringify([
        tabDocumentPath,
        findQuery,
        findOptions.matchCase,
        findOptions.useRegex,
        findOptions.wholeWord,
        activeFindIndex,
        navigationRequest,
      ]);
      const navigate = findScrollTargetRef.current !== scrollTarget;
      const active = richMatches[activeFindIndex];
      if (navigate && view && active) revealCodeHit(view, active);
      const ranges = view
        ? richMatches.map((match) => richMatchRange(view, match))
        : collectEditorFindRanges(root, findQuery, findOptions);
      if (!view) setRichMatchCount(ranges.length);
      if (navigate) {
        findScrollTargetRef.current = scrollTarget;
        scrollRangeIntoView(ranges[activeFindIndex]);
      }
      // 正文 Range 可以复用，代码行会随 CodeMirror 的滚动而重建。
      const codeIndices = richMatches.flatMap((match, i) =>
        match.codePos === undefined ? [] : [i],
      );
      clearEditorFindHighlights();
      clearFallbackHighlights = renderEditorFindHighlightFallback(
        root,
        view && codeIndices.length
          ? () => {
              if (view.isDestroyed || view.state.doc !== richDoc) return [];
              for (const i of codeIndices)
                ranges[i] = richMatchRange(view, richMatches[i]);
              return ranges;
            }
          : ranges,
        activeFindIndex,
      );
    });

    return () => {
      cancelAnimationFrame(frame);
      clearFallbackHighlights();
    };
  }, [
    activeFindIndex,
    findOptions,
    findQuery,
    isFindOpen,
    liveDocumentRevision,
    richDoc,
    richMatches,
    richRuntime,
    navigationRequest,
    tabDocumentPath,
    tabMode,
  ]);

  useEffect(
    () => () => {
      clearEditorFindHighlights();
    },
    [],
  );

  const revealSourceMatch = useEffectEvent(() => {
    const textarea = sourceEditorRef.current;
    const match = rawMatches[activeFindIndex];
    if (!textarea || !match || document.activeElement === textarea) return;
    const start = sourceToTextarea(tabContent.slice(0, match.start)).length;
    const end =
      start + sourceToTextarea(tabContent.slice(match.start, match.end)).length;
    return revealSourceSelection(textarea, start, end);
  });

  useEffect(() => {
    if (!isFindOpen || !findQuery || tabMode !== "source") return;
    // 正文输入仅重新统计命中数。查找或翻页时才定位，避免下一帧劫持用户选区。
    return revealSourceMatch();
  }, [
    activeFindIndex,
    findQuery,
    findOptions,
    isFindOpen,
    navigationRequest,
    findFocusRequestKey,
    tabContent,
    tabMode,
    tabId,
    tabDocumentPath,
  ]);

  const handleSourceChange = useCallback(
    (content: string) => {
      const currentTab = getCurrentTab();
      if (!currentTab) return;
      const documentPath = getEditorDocumentPath(currentTab);
      takeOverSourceDocument(documentPath);
      setTabContent(groupId, tabId, content);
      syncFileContent(documentPath, content, tabId);
      if (!currentTab.filePath) return;
      editorSaveCoordinator.schedule(currentTab.filePath, content);
    },
    [getCurrentTab, groupId, setTabContent, syncFileContent, tabId],
  );
  const sourceEdit = useSplitSourceEdit(
    groupId,
    tabId,
    tabMode === "source" ? tabDocumentPath : null,
    tabContent,
    sourceEditorRef,
    handleSourceChange,
  );

  const openFindWidget = useCallback(() => {
    setIsFindOpen(true);
    // 搜索框已打开时再次触发快捷键，也要把焦点从正文收回到当前文件的查找输入框。
    setFindFocusRequestKey((current) => current + 1);
  }, []);

  useEffect(() => {
    return editorFindController.register(groupId, tabId, openFindWidget);
  }, [groupId, openFindWidget, tabId]);

  const closeFindWidget = useCallback(() => {
    setIsFindOpen(false);
    clearEditorFindHighlights();
  }, []);

  // 源码正文和通过 portal 挂载的查找框都应把快捷键路由到所在分栏。
  const activateGroup = useCallback(
    ({ target }: { target: EventTarget }) => {
      // 非活动预览的滚动条由预览自行处理，提前激活会卸载正在拖动的滚动表面。
      if (
        !(target instanceof Element) ||
        !target.closest(".editor-source-pane, [data-editor-find-ignore]")
      )
        return;
      const state = useEditorStore.getState();
      if (state.activeGroupId !== groupId) state.setActiveGroupId(groupId);
    },
    [groupId],
  );

  const handleKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        openFindWidget();
      }
    },
    [openFindWidget],
  );

  const stepMatch = useCallback(
    (direction: 1 | -1) => {
      setNavigationRequest((request) => request + 1);
      setActiveFindIndex((currentIndex) =>
        getSteppedMatchIndex(currentIndex, matchCount, direction),
      );
    },
    [matchCount],
  );

  const applyFindReplacement = useCallback(
    (content: string, shouldPushUndo = true) => {
      const currentTab = getCurrentTab();
      if (!currentTab) return;
      if (content === currentTab.content) return;
      if (shouldPushUndo) {
        const undoKey = `${groupId}:${tabId}:${getEditorDocumentPath(currentTab)}`;
        const undoStack =
          replacementUndoStacksRef.current.get(undoKey) ??
          new EditorReplacementHistory();
        undoStack.push(currentTab.content, content);
        replacementUndoStacksRef.current.set(undoKey, undoStack);
      }
      const documentPath = getEditorDocumentPath(currentTab);
      takeOverSourceDocument(documentPath);
      setTabContent(groupId, tabId, content);
      syncFileContent(documentPath, content, tabId);
      if (currentTab.filePath) {
        editorSaveCoordinator.schedule(currentTab.filePath, content);
      }
    },
    [getCurrentTab, groupId, setTabContent, syncFileContent, tabId],
  );

  const getCurrentReplacementTab = useCallback(async () => {
    // 分栏输入合并期间，先等草稿入库。冲突会打开新标签，此时不能替换旧文件。
    if (tabMode === "source") await flushEditorChange(groupId, tabId);
    let currentTab = getCurrentTab();
    if (!currentTab) return null;
    if (
      currentTab.mode === "rich" ||
      richDocumentSessionManager
        .getRuntime(getEditorDocumentPath(currentTab))
        ?.hasPendingDocumentChange?.()
    ) {
      // 查找结果可以来自旧 store 快照；替换前先把实时 BlockNote 文档序列化完成。
      await richDocumentSessionManager.serializePendingChange(
        getEditorDocumentPath(currentTab),
      );
      currentTab = getCurrentTab();
    }
    if (
      !currentTab ||
      useEditorStore
        .getState()
        .panelGroups.find((group) => group.id === groupId)?.activeTabId !==
        tabId ||
      getEditorDocumentPath(currentTab) !== tabDocumentPath ||
      currentTab.mode !== tabMode
    )
      return null;
    return currentTab;
  }, [getCurrentTab, tabDocumentPath, tabMode, groupId, tabId]);

  const replaceMatches = async (all: boolean) => {
    const currentTab = await getCurrentReplacementTab();
    if (!currentTab) return;
    if (currentTab.mode === "rich") {
      // 只操作当前显示的文档版本，绝不拿可见文本序号去替换 Markdown 里的 URL 或标记。
      if (
        !richRuntime?.editor ||
        richRuntime !==
          richDocumentSessionManager.getRuntime(
            getEditorDocumentPath(currentTab),
          ) ||
        richRuntime.editor.prosemirrorState.doc !== richDoc ||
        richRuntime.isReloading()
      )
        return;
      const selected = all
        ? richMatches
        : richMatches.slice(activeFindIndex, activeFindIndex + 1);
      replaceRichMatches(richRuntime, selected, replacement);
      return;
    }
    const currentMatches = findTextMatches(
      currentTab.content,
      findQuery,
      findOptions,
    );
    if (currentMatches.length === 0) return;
    applyFindReplacement(
      all
        ? replaceAllTextMatches(currentTab.content, currentMatches, replacement)
        : replaceTextMatch(
            currentTab.content,
            currentMatches[activeFindIndex],
            replacement,
          ),
    );
  };

  const undoLastReplacement = useCallback(async () => {
    const currentTab = await getCurrentReplacementTab();
    if (!currentTab) return;
    if (currentTab.mode === "rich") {
      if (
        richRuntime?.editor &&
        richRuntime ===
          richDocumentSessionManager.getRuntime(
            getEditorDocumentPath(currentTab),
          )
      )
        undoRichReplacement(richRuntime);
      return;
    }
    const undoKey = `${groupId}:${tabId}:${getEditorDocumentPath(currentTab)}`;
    const undoStack = replacementUndoStacksRef.current.get(undoKey);
    if (!undoStack) return;
    const previousContent = undoStack.pop(currentTab.content);
    if (previousContent === null) return;
    if (undoStack.size === 0) replacementUndoStacksRef.current.delete(undoKey);
    applyFindReplacement(previousContent, false);
  }, [
    applyFindReplacement,
    getCurrentReplacementTab,
    groupId,
    tabId,
    richRuntime,
  ]);

  // textarea 和 Chromium Selection 仅支持一个连续选区，禁止把中间正文纳入替换。
  const canSelectAllMatches =
    matchCount === 1 ||
    (tabMode === "source" &&
      matchCount > 1 &&
      rawMatches.every(
        (match, index) =>
          index === 0 || rawMatches[index - 1].end === match.start,
      ));
  const selectAllMatches = useCallback(() => {
    if (!findQuery || !canSelectAllMatches) return;
    if (tabMode === "source") {
      const textarea = sourceEditorRef.current;
      const firstMatch = rawMatches[0];
      const lastMatch = rawMatches[rawMatches.length - 1];
      textarea?.focus();
      textarea?.setSelectionRange(
        sourceToTextarea(tabContent.slice(0, firstMatch.start)).length,
        sourceToTextarea(tabContent.slice(0, lastMatch.end)).length,
      );
      return;
    }

    const view = richRuntime?.editor?.prosemirrorView;
    if (!view || view.state.doc !== richDoc || !richMatches[0]) return;
    const range = richMatchRange(view, richMatches[0]);
    if (range) selectEditorFindRanges([range]);
  }, [
    richRuntime,
    richMatches,
    richDoc,
    findQuery,
    canSelectAllMatches,
    rawMatches,
    tabContent,
    tabMode,
  ]);

  if (!tab) {
    return <EditorStateView status="empty" />;
  }

  if (tab.loadStatus === "error") {
    const retryPath = tab.failedFilePath ?? tab.filePath;
    return (
      <EditorStateView
        status="error"
        fileName={retryPath?.split(/[\\/]/).pop() || "未命名"}
        message={tab.errorMessage}
        onRetry={
          retryPath ? () => void openFile(retryPath, groupId) : undefined
        }
      />
    );
  }

  return (
    <div
      ref={editorRootRef}
      className="relative flex h-full flex-col overflow-hidden bg-[var(--bg-primary)]"
      onKeyDownCapture={handleKeyDownCapture}
      onFocusCapture={activateGroup}
      onPointerDownCapture={activateGroup}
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
        portalAnchor={editorRootRef.current}
        onQueryChange={setFindQuery}
        onReplacementChange={setReplacement}
        onStep={stepMatch}
        onClose={closeFindWidget}
        onToggleReplace={() => setIsReplaceOpen((current) => !current)}
        onOptionsChange={setFindOptions}
        onReplaceCurrent={() => replaceMatches(false)}
        onReplaceAll={() => replaceMatches(true)}
        canSelectAllMatches={canSelectAllMatches}
        onSelectAllMatches={selectAllMatches}
        onUndoReplace={undoLastReplacement}
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        {tabMode === "source" ? (
          <div className="editor-source-pane flex h-full min-h-0 flex-col">
            {tabParseErrorMessage ? (
              <div
                role="status"
                className="border-b border-[var(--border-color)] bg-[color-mix(in_srgb,var(--danger-color)_8%,var(--bg-primary))] px-4 py-2 text-xs text-[var(--danger-color)]"
              >
                {tabParseErrorMessage}
                。已保留完整源码，请修正后重试富文本模式。
              </div>
            ) : null}
            <div className="relative min-h-0 flex-1">
              <MarkdownSourceEditor
                key={tabId}
                ref={sourceEditorRef}
                fontFamily={appearance.codeFont}
                fontSize={appearance.fontSize}
                lineHeight={appearance.lineHeight}
                value={sourceEdit.value}
                resetKey={tabResetKey}
                scrollTop={tabScrollTop}
                onChange={sourceEdit.onChange}
                onScrollTopChange={(scrollTop) =>
                  setTabScrollTop(groupId, tabId, scrollTop)
                }
              />
            </div>
          </div>
        ) : tabDocumentPath ? (
          <RichDocumentPane
            groupId={groupId}
            tabId={tabId}
            path={tabDocumentPath}
          />
        ) : (
          <EditorStateView status="empty" />
        )}
      </div>
    </div>
  );
}
