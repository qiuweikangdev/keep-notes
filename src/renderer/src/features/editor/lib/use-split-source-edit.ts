import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { showAppToast } from "@/lib/app-toast";
import { useEditorStore } from "@/store/editor.store";
import { getEditorDocumentPath } from "./editor-document-path";
import { sourceToTextarea } from "./source-line-endings";
import {
  registerEditorChangeFlusher,
  richDocumentSessionManager,
} from "./editor-runtime";

// 输入通常只改变一个连续区域。无法确定两端的修改互不重叠时，保留独立草稿。
function changedRange(base: string, next: string) {
  let start = 0;
  let end = base.length;
  let nextEnd = next.length;
  while (start < end && start < nextEnd && base[start] === next[start]) start++;
  while (
    end > start &&
    nextEnd > start &&
    base[end - 1] === next[nextEnd - 1]
  ) {
    end--;
    nextEnd--;
  }
  return { start, end, text: next.slice(start, nextEnd) };
}

function syncFocusedSource(
  input: HTMLTextAreaElement,
  previous: string,
  next: string,
) {
  if (input.value !== sourceToTextarea(previous)) return;
  const range = changedRange(input.value, sourceToTextarea(next));
  input.setRangeText(range.text, range.start, range.end, "preserve");
}

export function mergeSplitSourceEdit(
  base: string,
  rich: string,
  source: string,
): string | null {
  if (base === rich || rich === source) return source;
  if (base === source) return rich;
  const left = changedRange(base, rich);
  const right = changedRange(base, source);
  if (left.end <= right.start) {
    return (
      base.slice(0, left.start) +
      left.text +
      base.slice(left.end, right.start) +
      right.text +
      base.slice(right.end)
    );
  }
  if (right.end <= left.start) {
    return (
      base.slice(0, right.start) +
      right.text +
      base.slice(right.end, left.start) +
      left.text +
      base.slice(left.end)
    );
  }
  return null;
}

interface SourceDraft {
  path: string;
  value: string;
}

export function useSplitSourceEdit(
  groupId: string,
  tabId: string,
  path: string | null,
  value: string,
  textarea: RefObject<HTMLTextAreaElement | null>,
  commit: (content: string) => void,
) {
  const pending = useRef<SourceDraft | null>(null);
  const [draft, setDraft] = useState<SourceDraft | null>(null);

  useLayoutEffect(() => {
    if (!path) return;
    // 光标进入源码后、第一次输入前，另一栏可能刚好完成序列化。
    // 在 React 写回受控 value 前局部合入，保留与原文字对应的选区。
    return useEditorStore.subscribe((state, previous) => {
      const input = textarea.current;
      if (!input || pending.current || document.activeElement !== input) return;
      const tab = state.panelGroups
        .find((g) => g.id === groupId)
        ?.tabs.find((t) => t.id === tabId);
      if (tab?.mode !== "source" || getEditorDocumentPath(tab) !== path) return;
      const before = previous.panelGroups
        .find((g) => g.id === groupId)
        ?.tabs.find((t) => t.id === tabId);
      if (
        before &&
        before.content !== tab.content &&
        getEditorDocumentPath(before) === path
      ) {
        syncFocusedSource(input, before.content, tab.content);
      }
    });
  }, [groupId, tabId, path, textarea]);

  function change(next: string) {
    if (!path) return;
    if (pending.current?.path === path) {
      pending.current.value = next;
      setDraft({ ...pending.current });
      return;
    }
    const runtime = richDocumentSessionManager.getRuntime(path);
    if (!runtime?.hasPendingDocumentChange?.()) {
      commit(next);
      return;
    }
    // 只有另一栏的实时文档领先于源码时才等待。等待期间继续显示并收集源码输入。
    const edit = { path, value: next };
    pending.current = edit;
    setDraft({ ...edit });
    const saveDraft = () => {
      const state = useEditorStore.getState();
      const group = state.activeGroupId;
      const draftId = state.addTab(group);
      state.setTabMode(group, draftId, "source");
      state.setTabContent(group, draftId, edit.value);
      showAppToast("两栏的修改无法自动合并，源码已保留在新的未命名标签。");
    };
    const flush = async () => {
      try {
        while (
          richDocumentSessionManager.getRuntime(edit.path) === runtime &&
          runtime.hasPendingDocumentChange?.()
        ) {
          const revision = runtime.getDocumentRevision?.();
          await richDocumentSessionManager.serializePendingChange(edit.path);
          if (
            runtime.hasPendingDocumentChange?.() &&
            revision === runtime.getDocumentRevision?.()
          ) {
            saveDraft();
            return;
          }
        }
      } catch {
        saveDraft();
        return;
      }
      const current = useEditorStore
        .getState()
        .panelGroups.find((group) => group.id === groupId)
        ?.tabs.find((tab) => tab.id === tabId);
      if (
        !current ||
        current.mode !== "source" ||
        getEditorDocumentPath(current) !== edit.path
      ) {
        saveDraft();
        return;
      }
      const merged = mergeSplitSourceEdit(value, current.content, edit.value);
      if (merged === null) {
        saveDraft();
        return;
      }
      // 只替换从富文本合入的范围，避免受控 textarea 重写整篇后光标跳到末尾。
      const input = textarea.current;
      if (input && document.activeElement === input) {
        syncFocusedSource(input, edit.value, merged);
      }
      commit(merged);
    };
    const saving = flush().finally(() => {
      unregister();
      if (pending.current === edit) {
        pending.current = null;
        setDraft(null);
      }
    });
    const unregister = registerEditorChangeFlusher(
      groupId,
      tabId,
      () => saving,
    );
  }

  return {
    value: draft && draft.path === path ? draft.value : value,
    onChange: change,
  };
}
