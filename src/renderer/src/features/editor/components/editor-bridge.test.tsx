import { act, cleanup, render } from "@testing-library/react";
import type { CloseSaveSnapshot } from "@shared/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backgroundEditorSaveCoordinator,
  editorSaveCoordinator,
  richDocumentSessionManager,
} from "@/features/editor/lib/editor-runtime";
import { BACKGROUND_EDITOR_SAVE_GROUP_ID } from "@/features/editor/lib/editor-background-save-coordinator";
import { useEditorStore } from "@/store/editor.store";
import { CodeResult } from "@shared/types";
import { registerEditorChangeFlusher } from "../lib/editor-runtime";
import { EditorBridge } from "./editor-bridge";

const updateDirtyState = vi.fn();
const bridge = window as unknown as {
  __prepareEditorUpdate: () => Promise<string | null>;
  __isEditorUpdateReady: () => boolean;
  __getNextDirtyEditor: () => Promise<CloseSaveSnapshot | null>;
  __onCloseSaveSuccess: (
    groupId: string,
    tabId: string,
    filePath: string,
    content: string,
  ) => void;
};

function seedBackgroundDraft(): void {
  const baseGroup = useEditorStore.getState().panelGroups[0];
  const cleanTab = {
    ...baseGroup.tabs[0],
    id: "tab-clean",
    filePath: "/notes/clean.md",
    content: "clean",
    isDirty: false,
    saveStatus: "clean" as const,
  };
  const draftTab = {
    ...baseGroup.tabs[0],
    id: "tab-draft",
    filePath: null,
    content: "draft",
    isDirty: true,
    saveStatus: "dirty" as const,
  };

  useEditorStore.setState({
    activeGroupId: "group-1",
    panelGroups: [
      {
        ...baseGroup,
        id: "group-1",
        activeTabId: cleanTab.id,
        tabs: [cleanTab, draftTab],
      },
    ],
  });
}

describe("EditorBridge update preparation", () => {
  const writeFile = vi.fn(),
    readFile = vi.fn(),
    saveAs = vi.fn();
  const saved = {
    code: CodeResult.Success,
    data: { filePath: "/notes/draft.md" },
  };
  const state = useEditorStore.getState;
  const file = "/notes/clean.md";
  beforeEach(() => {
    writeFile.mockReset().mockResolvedValue(undefined);
    readFile.mockReset().mockResolvedValue("clean");
    saveAs.mockReset().mockResolvedValue(saved);
    vi.stubGlobal("electronAPI", {
      updateDirtyState,
      writeFile,
      readFile,
      saveAs,
    });
    seedBackgroundDraft();
    render(<EditorBridge />);
  });
  afterEach(() => {
    cleanup();
    backgroundEditorSaveCoordinator.cancelAll();
    for (const path of editorSaveCoordinator.getPendingPaths())
      editorSaveCoordinator.cancel(path);
    vi.unstubAllGlobals();
  });

  it("saves a source edit and a named draft once across split panes without switching tabs", async () => {
    state().setTabTemporaryTitle("group-1", "tab-draft", "会议");
    state().addPanelGroup("horizontal", "group-1", "tab-draft");
    const active = state().activeGroupId;
    const unregister = registerEditorChangeFlusher(
      "group-1",
      "tab-clean",
      async () => {
        state().setTabContent("group-1", "tab-clean", "latest");
        editorSaveCoordinator.schedule(file, "latest");
      },
    );
    try {
      expect(await bridge["__prepareEditorUpdate"]()).toBeNull();
      expect(writeFile).toHaveBeenCalledWith(file, "latest");
      expect(saveAs).toHaveBeenCalledExactlyOnceWith("draft", "会议");
      expect(state().activeGroupId).toBe(active);
      expect(
        state()
          .panelGroups.flatMap((group) => group.tabs)
          .filter((tab) => tab.filePath === saved.data.filePath),
      ).toHaveLength(2);
      expect(bridge["__isEditorUpdateReady"]()).toBe(true);
      state().setTabContent("group-1", "tab-clean", "typed later");
      expect(bridge["__isEditorUpdateReady"]()).toBe(false);
    } finally {
      unregister();
    }
  });

  it("checks a stale dirty flag against disk without rewriting an already saved file", async () => {
    state().setTabDirty("group-1", "tab-clean", true);
    state().setTabContent("group-1", "tab-draft", "");
    expect(await bridge["__prepareEditorUpdate"]()).toBeNull();
    expect(readFile).toHaveBeenCalledWith(file);
    expect(writeFile).not.toHaveBeenCalled();
    expect(saveAs).not.toHaveBeenCalled();
    expect(state().panelGroups[0].tabs[0].isDirty).toBe(false);
  });

  it("stops before overwriting a conflicting file or a newer edit", async () => {
    state().setTabDirty("group-1", "tab-clean", true);
    readFile.mockResolvedValueOnce("external");
    expect(await bridge["__prepareEditorUpdate"]()).toContain("不一致");
    expect(writeFile).not.toHaveBeenCalled();
    expect(saveAs).not.toHaveBeenCalled();
    saveAs.mockImplementationOnce(async () => {
      state().setTabContent("group-1", "tab-draft", "new draft");
      return saved;
    });
    expect(await bridge["__prepareEditorUpdate"]()).toContain("正在变化");
    expect(state().panelGroups[0].tabs[1]).toMatchObject({
      content: "new draft",
      filePath: null,
      isDirty: true,
    });
  });

  it("retains unsaved drafts on cancel and only prompts for the remaining draft on retry", async () => {
    const other = state().addTab("group-1");
    state().setTabContent("group-1", other, "other");
    saveAs
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce({ code: CodeResult.Fail })
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: { filePath: "/notes/other.md" },
      });
    expect(await bridge["__prepareEditorUpdate"]()).toContain("已取消");
    expect(bridge["__isEditorUpdateReady"]()).toBe(false);
    expect(await bridge["__prepareEditorUpdate"]()).toBeNull();
    expect(saveAs.mock.calls.map(([text]) => text)).toEqual([
      "draft",
      "other",
      "other",
    ]);
  });

  it("retries failed background and active writes before allowing installation", async () => {
    const flush = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    backgroundEditorSaveCoordinator.track({
      path: "/notes/old.md",
      flush,
      getContent: () => "old",
      release: vi.fn(),
    });
    writeFile.mockRejectedValueOnce(new Error("write failed"));
    editorSaveCoordinator.schedule(file, "clean");
    expect(await bridge["__prepareEditorUpdate"]()).toContain("old.md");
    expect(await bridge["__prepareEditorUpdate"]()).toContain("clean.md");
    expect(bridge["__isEditorUpdateReady"]()).toBe(false);
    expect(await bridge["__prepareEditorUpdate"]()).toBeNull();
  });
});

describe("EditorBridge close protection", () => {
  beforeEach(() => {
    updateDirtyState.mockReset();
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { updateDirtyState },
    });
    seedBackgroundDraft();
  });

  afterEach(() => {
    cleanup();
    backgroundEditorSaveCoordinator.cancelAll();
  });

  it("reports a background draft and selects it for close saving", async () => {
    render(<EditorBridge />);

    expect(updateDirtyState).toHaveBeenLastCalledWith(true);
    await expect((window as any).__getNextDirtyEditor()).resolves.toEqual({
      groupId: "group-1",
      tabId: "tab-draft",
      content: "draft",
      filePath: null,
    });
    expect(useEditorStore.getState().panelGroups[0].activeTabId).toBe(
      "tab-draft",
    );
  });

  it("marks the exact saved draft clean and assigns its Save As path", () => {
    render(<EditorBridge />);

    act(() => {
      (window as any).__onCloseSaveSuccess(
        "group-1",
        "tab-draft",
        "/notes/draft.md",
        "draft",
      );
    });

    const draft = useEditorStore
      .getState()
      .panelGroups[0].tabs.find((tab) => tab.id === "tab-draft");
    expect(draft).toMatchObject({
      filePath: "/notes/draft.md",
      isDirty: false,
    });
    expect(updateDirtyState).toHaveBeenLastCalledWith(false);
  });

  it("keeps a draft dirty when its content changes while the snapshot is saving", async () => {
    render(<EditorBridge />);

    await expect((window as any).__getNextDirtyEditor()).resolves.toMatchObject(
      {
        content: "draft",
        filePath: null,
      },
    );

    act(() => {
      useEditorStore
        .getState()
        .setTabContent("group-1", "tab-draft", 'new "draft"\nline');
      (window as any).__onCloseSaveSuccess(
        "group-1",
        "tab-draft",
        "/notes/draft.md",
        "draft",
      );
    });

    const draft = useEditorStore
      .getState()
      .panelGroups[0].tabs.find((tab) => tab.id === "tab-draft");
    expect(draft).toMatchObject({
      filePath: "/notes/draft.md",
      content: 'new "draft"\nline',
      isDirty: true,
    });
    await expect((window as any).__getNextDirtyEditor()).resolves.toEqual({
      groupId: "group-1",
      tabId: "tab-draft",
      content: 'new "draft"\nline',
      filePath: "/notes/draft.md",
      baseContent: "draft",
    });
    expect(updateDirtyState).toHaveBeenLastCalledWith(true);
  });

  it("serializes a live rich revision before returning its close snapshot", async () => {
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        activeTabId: "tab-clean",
        tabs: group.tabs.map((tab) =>
          tab.id === "tab-clean"
            ? { ...tab, isDirty: true, saveStatus: "dirty" as const }
            : { ...tab, isDirty: false, saveStatus: "clean" as const },
        ),
      })),
    }));
    const releaseRuntime = richDocumentSessionManager.registerRuntime(
      "/notes/clean.md",
      {
        path: "/notes/clean.md",
        surface: document.createElement("div"),
        serializePendingChange: vi.fn(async () => {
          useEditorStore
            .getState()
            .setTabContent("group-1", "tab-clean", "latest live content");
        }),
        cancelPendingWork: vi.fn(),
        destroy: vi.fn(),
        isDirty: () => true,
        isSaving: () => false,
        isReloading: () => false,
      },
    );
    render(<EditorBridge />);

    await expect((window as any).__getNextDirtyEditor()).resolves.toMatchObject(
      {
        groupId: "group-1",
        tabId: "tab-clean",
        content: "latest live content",
      },
    );
    releaseRuntime();
  });

  it("waits for older writes and drains the newest version before allowing close", async () => {
    const path = "/notes/slow.md";
    useEditorStore.getState().setTabFilePath("group-1", "tab-draft", path);
    let finishFirst!: () => void;
    const delayedWrite = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    const writes: string[] = [];
    Object.assign(window.electronAPI, {
      writeFile: async (_path: string, content: string) => {
        if (content === "first") await delayedWrite;
        writes.push(content);
      },
    });
    editorSaveCoordinator.schedule(path, "first");
    const writing = editorSaveCoordinator.flush(path);
    useEditorStore.getState().setTabContent("group-1", "tab-draft", "latest");
    editorSaveCoordinator.schedule(path, "latest");
    render(<EditorBridge />);

    const { __getNextDirtyEditor: nextDirty } = bridge;
    const close = nextDirty();
    expect(updateDirtyState).toHaveBeenLastCalledWith(true);
    finishFirst();
    await writing;
    await expect(close).resolves.toBeNull();
    expect(writes).toEqual(["first", "latest"]);
    expect(updateDirtyState).toHaveBeenLastCalledWith(false);
    expect(editorSaveCoordinator.hasPending(path)).toBe(false);
  });

  it("keeps a failed write for direct close saving until its exact snapshot is acknowledged", async () => {
    const path = "/notes/retry.md";
    useEditorStore.getState().setTabFilePath("group-1", "tab-draft", path);
    Object.assign(window.electronAPI, {
      writeFile: vi.fn().mockRejectedValue(new Error("failed")),
    });
    editorSaveCoordinator.schedule(path, "draft");
    render(<EditorBridge />);
    const { __getNextDirtyEditor: nextDirty, __onCloseSaveSuccess: saved } =
      bridge;
    await expect(nextDirty()).resolves.toMatchObject({
      filePath: path,
      content: "draft",
    });
    expect(editorSaveCoordinator.hasPending(path)).toBe(true);
    saved("group-1", "tab-draft", path, "draft");
    expect(editorSaveCoordinator.hasPending(path)).toBe(false);
    expect(updateDirtyState).toHaveBeenLastCalledWith(false);
  });

  it("does not clear newer live edits while confirming an older close snapshot", () => {
    const path = "/notes/current.md";
    useEditorStore.getState().setTabFilePath("group-1", "tab-draft", path);
    useEditorStore.getState().setTabDirty("group-1", "tab-draft", true);
    const release = richDocumentSessionManager.registerRuntime(path, {
      path,
      surface: document.createElement("div"),
      hasPendingDocumentChange: () => true,
      serializePendingChange: vi.fn(async () => undefined),
      cancelPendingWork: vi.fn(),
      destroy: vi.fn(),
      isDirty: () => true,
      isSaving: () => false,
      isReloading: () => false,
    });
    try {
      render(<EditorBridge />);
      const { __onCloseSaveSuccess: saved } = bridge;
      saved("group-1", "tab-draft", path, "draft");
      expect(updateDirtyState).toHaveBeenLastCalledWith(true);
    } finally {
      release();
    }
  });

  it("keeps close protection active while a reused large document saves in background", async () => {
    const release = vi.fn();
    backgroundEditorSaveCoordinator.track({
      path: "/notes/large.md",
      flush: vi.fn().mockResolvedValue(false),
      getContent: () => "# Latest serialized content",
      release,
    });
    editorSaveCoordinator.schedule(
      "/notes/large.md",
      "# Latest serialized content",
    );
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({
          ...tab,
          isDirty: false,
          saveStatus: "clean" as const,
        })),
      })),
    }));

    render(<EditorBridge />);

    expect(updateDirtyState).toHaveBeenLastCalledWith(true);
    await expect((window as any).__getNextDirtyEditor()).resolves.toEqual({
      groupId: BACKGROUND_EDITOR_SAVE_GROUP_ID,
      tabId: "/notes/large.md",
      filePath: "/notes/large.md",
      content: "# Latest serialized content",
    });

    act(() => {
      (window as any).__onCloseSaveSuccess(
        BACKGROUND_EDITOR_SAVE_GROUP_ID,
        "/notes/large.md",
        "/notes/large.md",
        "# Latest serialized content",
      );
    });
    expect(release).toHaveBeenCalledOnce();
    expect(editorSaveCoordinator.hasPending("/notes/large.md")).toBe(false);
    expect(updateDirtyState).toHaveBeenLastCalledWith(false);
  });

  it("keeps a newer background revision pending when an older close snapshot finishes", async () => {
    const path = "/notes/shared-large.md";
    const release = vi.fn();
    backgroundEditorSaveCoordinator.track({
      path,
      flush: vi.fn().mockResolvedValue(false),
      getContent: () => editorSaveCoordinator.getPendingContent(path),
      release,
    });
    editorSaveCoordinator.schedule(path, "# First snapshot");
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({
          ...tab,
          isDirty: false,
          saveStatus: "clean" as const,
        })),
      })),
    }));
    render(<EditorBridge />);

    await expect((window as any).__getNextDirtyEditor()).resolves.toMatchObject(
      {
        content: "# First snapshot",
      },
    );
    editorSaveCoordinator.schedule(path, "# Newer snapshot");

    act(() => {
      (window as any).__onCloseSaveSuccess(
        BACKGROUND_EDITOR_SAVE_GROUP_ID,
        path,
        path,
        "# First snapshot",
      );
    });

    expect(backgroundEditorSaveCoordinator.hasPending(path)).toBe(true);
    expect(editorSaveCoordinator.getPendingContent(path)).toBe(
      "# Newer snapshot",
    );
    expect(release).not.toHaveBeenCalled();
    await expect((window as any).__getNextDirtyEditor()).resolves.toMatchObject(
      {
        content: "# Newer snapshot",
      },
    );
    act(() => {
      (window as any).__onCloseSaveSuccess(
        BACKGROUND_EDITOR_SAVE_GROUP_ID,
        path,
        path,
        "# Newer snapshot",
      );
    });
    expect(backgroundEditorSaveCoordinator.hasPending(path)).toBe(false);
    expect(editorSaveCoordinator.hasPending(path)).toBe(false);
    expect(release).toHaveBeenCalledOnce();
  });
});
