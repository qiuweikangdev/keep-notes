import { useRef } from "react";
import { useEditorStore, type EditorMode } from "@/store/editor.store";
import { getEditorDocumentPath } from "./editor-document-path";
import { toRichPaneKey, type RichPaneKey } from "./rich-pane-view-state";

interface EditorBody {
  mode: EditorMode;
  element: HTMLElement;
}

const bodies = new Map<RichPaneKey, EditorBody>();
let pending: { finish: () => void; cancel: () => void } | null = null;

// 源码输入框和真实富文本表面可能晚于菜单关闭挂载，只在目标接管当前窗格后消费请求。
export function registerEditorBody(
  groupId: string,
  tabId: string,
  mode: EditorMode,
  element: HTMLElement | null | undefined,
) {
  if (!element) return;
  const key = toRichPaneKey(groupId, tabId);
  const body = { mode, element };
  bodies.set(key, body);
  pending?.finish();
  return () => {
    if (bodies.get(key) === body) bodies.delete(key);
  };
}

export function requestEditorBodyFocus(
  groupId: string,
  tabId: string,
  origin = document.activeElement,
) {
  const readActive = () => {
    const state = useEditorStore.getState();
    if (state.activeGroupId !== groupId) return;
    const group = state.panelGroups.find(
      (candidate) => candidate.id === groupId,
    );
    if (group?.activeTabId !== tabId) return;
    return group.tabs.find((tab) => tab.id === tabId);
  };
  const tab = readActive();
  if (!tab || tab.loadStatus !== "ready") return;
  const key = toRichPaneKey(groupId, tabId);
  const path = getEditorDocumentPath(tab);
  pending?.cancel();

  // 只在存在未完成请求时订阅。切换目标、点击别处或转去查找框都应取消回焦。
  const cancel = () => {
    if (pending?.cancel !== cancel) return;
    pending = null;
    unsubscribe();
    document.removeEventListener("pointerdown", cancel, true);
    document.removeEventListener("focusin", cancel, true);
  };
  const checkTarget = () => {
    const current = readActive();
    if (
      !current ||
      current.loadStatus !== "ready" ||
      current.mode !== tab.mode ||
      getEditorDocumentPath(current) !== path
    )
      cancel();
  };
  const unsubscribe = useEditorStore.subscribe(checkTarget);
  const finish = () => {
    if (pending?.finish !== finish) return;
    const target = bodies.get(key);
    if (!target || target.mode !== tab.mode || !target.element.isConnected)
      return;
    cancel();
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused !== origin) return;
    if (!target.element.contains(focused))
      target.element.focus({ preventScroll: true });
  };
  pending = { finish, cancel };
  document.addEventListener("pointerdown", cancel, true);
  document.addEventListener("focusin", cancel, true);
  queueMicrotask(finish);
}

export function createEditorDraft(groupId: string) {
  const state = useEditorStore.getState();
  const tabId = state.addTab(groupId);
  state.setActiveTab(groupId, tabId);
  requestEditorBodyFocus(groupId, tabId);
}

// 仅进入正文的动作接管 Radix 的回焦，按 Escape 仍返回菜单按钮。
export function useEditorMenuFocus() {
  const returnsToBody = useRef(false);
  return {
    selectBody: (action: () => void) => () => {
      returnsToBody.current = true;
      action();
    },
    onCloseAutoFocus: (event: Event) => {
      if (returnsToBody.current) event.preventDefault();
      returnsToBody.current = false;
    },
  };
}
