import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useEditorStore } from "@/store/editor.store";
import {
  createEditorDraft,
  registerEditorBody,
  requestEditorBodyFocus,
} from "./editor-body-focus";

describe("editor body focus", () => {
  const groupId = "focus-panel";
  const cleanups: (() => void)[] = [];
  function body(tabId: string, mode: "source" | "rich" = "rich") {
    const input = document.createElement("textarea");
    document.body.append(input);
    const unregister = registerEditorBody(groupId, tabId, mode, input);
    cleanups.push(() => {
      unregister?.();
      input.remove();
    });
    return input;
  }
  beforeEach(() => {
    useEditorStore.setState({
      panelGroups: [
        { id: groupId, activeTabId: "", tabs: [], direction: "horizontal" },
      ],
      activeGroupId: groupId,
    });
  });
  afterEach(() => {
    useEditorStore.setState({ activeGroupId: "" });
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  it("waits for the requested tab and mode, then consumes the request once", async () => {
    createEditorDraft(groupId);
    const id = useEditorStore.getState().panelGroups[0].activeTabId;
    await Promise.resolve();
    expect(body(id, "source")).not.toHaveFocus();
    expect(body(id)).toHaveFocus();
    expect(body(id)).not.toHaveFocus();
  });

  it("leaves a newly focused search field alone during a delayed mount", async () => {
    const search = body("search");
    createEditorDraft(groupId);
    const id = useEditorStore.getState().panelGroups[0].activeTabId;
    search.focus();
    await Promise.resolve();
    body(id);
    expect(search).toHaveFocus();
  });

  it("ignores a delayed request when focus moved before serialization finished", async () => {
    const origin = body("origin");
    origin.focus();
    const id = useEditorStore.getState().addTab(groupId);
    body(id);
    const search = body("search");
    search.focus();
    requestEditorBodyFocus(groupId, id, origin);
    await Promise.resolve();
    expect(search).toHaveFocus();
  });

  it("cancels requests on pointer down or a change of active tab", () => {
    createEditorDraft(groupId);
    const first = useEditorStore.getState().panelGroups[0].activeTabId;
    document.body.dispatchEvent(new Event("pointerdown"));
    expect(body(first)).not.toHaveFocus();
    createEditorDraft(groupId);
    const second = useEditorStore.getState().panelGroups[0].activeTabId;
    useEditorStore.getState().setActiveTab(groupId, first);
    useEditorStore.getState().setActiveTab(groupId, second);
    expect(body(second)).not.toHaveFocus();
  });
});
