import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEditorStore } from "@/store/editor.store";
import { CodeResult } from "@/types";
import {
  editorSaveCoordinator,
  registerEditorChangeFlusher,
} from "./editor-runtime";
import { registerEditorBody } from "./editor-body-focus";
import { closeEditorTab } from "./editor-tab-closing";

function seedTab(filePath: string | null, content: string): void {
  const group = useEditorStore.getState().panelGroups[0];
  useEditorStore.setState({
    activeGroupId: group.id,
    panelGroups: [
      {
        ...group,
        activeTabId: "tab-close",
        tabs: [
          {
            ...group.tabs[0],
            id: "tab-close",
            filePath,
            diskContent: filePath ? content : undefined,
            pendingFilePath: null,
            content,
            isDirty: true,
            saveStatus: "dirty",
            temporaryTitle: "关闭测试",
          },
        ],
      },
    ],
  });
}

describe("closeEditorTab", () => {
  const saveAs = vi.fn();
  const confirmCloseUntitled = vi.fn();
  const writeFile = vi.fn();

  beforeEach(() => {
    const state = useEditorStore.getState();
    const group = state.panelGroups[0];
    if (group.tabs.length === 0) state.addTab(group.id);
    saveAs.mockResolvedValue({
      code: CodeResult.Success,
      data: { filePath: "C:/notes/saved-draft.md" },
    });
    confirmCloseUntitled.mockResolvedValue("save");
    writeFile.mockResolvedValue(undefined);
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        ...window.electronAPI,
        confirmCloseUntitled,
        saveAs,
        writeFile,
      },
    });
  });

  afterEach(() => {
    editorSaveCoordinator.cancel("C:/notes/close.md");
    vi.clearAllMocks();
  });

  it("flushes and saves the latest named document before removing its tab", async () => {
    seedTab("C:/notes/close.md", "stale");
    const unregister = registerEditorChangeFlusher(
      useEditorStore.getState().activeGroupId,
      "tab-close",
      async () => {
        useEditorStore
          .getState()
          .setTabContent(
            useEditorStore.getState().activeGroupId,
            "tab-close",
            "latest",
          );
        editorSaveCoordinator.schedule("C:/notes/close.md", "latest");
      },
    );

    await expect(
      closeEditorTab(useEditorStore.getState().activeGroupId, "tab-close"),
    ).resolves.toBe(true);

    expect(writeFile).toHaveBeenCalledWith(
      "C:/notes/close.md",
      "latest",
      "stale",
    );
    expect(useEditorStore.getState().panelGroups[0]?.tabs).toHaveLength(0);
    unregister();
  });

  it.each(["loading", "ready"])(
    "does not close or write a replacement document while saving the old tab (%s)",
    async (phase) => {
      seedTab("C:/notes/close.md", "Old document");
      const state = useEditorStore.getState();
      const group = state.activeGroupId;
      let finish!: () => void;
      writeFile.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      const closing = closeEditorTab(group, "tab-close");
      await vi.waitFor(() => expect(writeFile).toHaveBeenCalledOnce());
      state.beginTabLoad(group, "tab-close", "C:/notes/other.md");
      if (phase === "ready") {
        state.completeTabLoad(
          group,
          "tab-close",
          "C:/notes/other.md",
          "New document",
        );
      }
      finish();
      const closed = await closing;
      expect(writeFile.mock.calls).toEqual([
        ["C:/notes/close.md", "Old document", "Old document"],
      ]);
      expect(closed).toBe(false);
      expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
        loadStatus: phase,
        content: phase === "ready" ? "New document" : "Old document",
      });
    },
  );

  it.each(["initial flush", "discard", "save as"])(
    "preserves a replacement file opened during %s",
    async (stage) => {
      seedTab(null, "Draft");
      const state = useEditorStore.getState();
      const group = state.activeGroupId;
      const replace = () => {
        state.beginTabLoad(group, "tab-close", "C:/notes/other.md");
        state.completeTabLoad(
          group,
          "tab-close",
          "C:/notes/other.md",
          "New document",
        );
      };
      const unregister = registerEditorChangeFlusher(
        group,
        "tab-close",
        async () => {
          if (stage === "initial flush") replace();
        },
      );
      if (stage === "discard")
        confirmCloseUntitled.mockImplementationOnce(async () => {
          replace();
          return "discard";
        });
      if (stage === "save as")
        saveAs.mockImplementationOnce(async () => {
          replace();
          return {
            code: CodeResult.Success,
            data: { filePath: "C:/notes/saved-draft.md" },
          };
        });
      try {
        await expect(closeEditorTab(group, "tab-close")).resolves.toBe(false);
        expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
          filePath: "C:/notes/other.md",
          content: "New document",
        });
        expect(writeFile).not.toHaveBeenCalled();
      } finally {
        unregister();
      }
    },
  );

  it("keeps an untitled dirty tab when Save As is cancelled", async () => {
    seedTab(null, "# Draft");
    saveAs.mockResolvedValue({ code: -1, data: null });

    await expect(
      closeEditorTab(useEditorStore.getState().activeGroupId, "tab-close"),
    ).resolves.toBe(false);

    expect(saveAs).toHaveBeenCalledWith("# Draft", "关闭测试");
    expect(useEditorStore.getState().panelGroups[0].tabs).toHaveLength(1);
  });

  it("keeps an untitled dirty tab when closing is cancelled", async () => {
    seedTab(null, "# Draft");
    confirmCloseUntitled.mockResolvedValue("cancel");

    await expect(
      closeEditorTab(useEditorStore.getState().activeGroupId, "tab-close"),
    ).resolves.toBe(false);

    expect(confirmCloseUntitled).toHaveBeenCalledWith("关闭测试");
    expect(saveAs).not.toHaveBeenCalled();
    expect(useEditorStore.getState().panelGroups[0].tabs).toHaveLength(1);
  });

  it("returns to the source selection on cancel without selecting the whole draft", async () => {
    seedTab(null, "abcd");
    const groupId = useEditorStore.getState().activeGroupId;
    useEditorStore.getState().setTabMode(groupId, "tab-close", "source");
    const textarea = document.createElement("textarea");
    textarea.value = "abcd";
    textarea.setSelectionRange(1, 3);
    document.body.append(textarea);
    const release = registerEditorBody(
      groupId,
      "tab-close",
      "source",
      textarea,
    );
    confirmCloseUntitled.mockResolvedValue("cancel");
    try {
      expect(await closeEditorTab(groupId, "tab-close")).toBe(false);
      expect(textarea).toHaveFocus();
      expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([1, 3]);
    } finally {
      release?.();
      textarea.remove();
    }
  });

  it("discards an untitled dirty tab without opening Save As", async () => {
    seedTab(null, "# Draft");
    confirmCloseUntitled.mockResolvedValue("discard");

    await expect(
      closeEditorTab(useEditorStore.getState().activeGroupId, "tab-close"),
    ).resolves.toBe(true);

    expect(saveAs).not.toHaveBeenCalled();
    expect(useEditorStore.getState().panelGroups[0]?.tabs).toHaveLength(0);
  });

  it("saves an untitled dirty tab before removing it", async () => {
    seedTab(null, "# Draft");

    await expect(
      closeEditorTab(useEditorStore.getState().activeGroupId, "tab-close"),
    ).resolves.toBe(true);

    expect(saveAs).toHaveBeenCalledWith("# Draft", "关闭测试");
    expect(useEditorStore.getState().panelGroups[0]?.tabs).toHaveLength(0);
  });
  it("saves edits arriving while Save As is pending before closing", async () => {
    seedTab(null, "Before");
    const groupId = useEditorStore.getState().activeGroupId;
    let finish!: (result: {
      code: CodeResult;
      data: { filePath: string };
    }) => void;
    saveAs.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const closing = closeEditorTab(groupId, "tab-close");
    await vi.waitFor(() => expect(saveAs).toHaveBeenCalled());
    useEditorStore
      .getState()
      .setTabContent(groupId, "tab-close", "During Save As");
    finish({
      code: CodeResult.Success,
      data: { filePath: "C:/notes/saved-draft.md" },
    });
    await expect(closing).resolves.toBe(true);
    expect(writeFile).toHaveBeenLastCalledWith(
      "C:/notes/saved-draft.md",
      "During Save As",
      "Before",
    );
    expect(useEditorStore.getState().panelGroups[0].tabs).toHaveLength(0);
  });

  it("uses edits arriving while the close confirmation is pending", async () => {
    seedTab(null, "Before");
    const groupId = useEditorStore.getState().activeGroupId;
    let confirm!: (action: string) => void;
    confirmCloseUntitled.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    );
    const closing = closeEditorTab(groupId, "tab-close");
    await vi.waitFor(() => expect(confirmCloseUntitled).toHaveBeenCalled());
    useEditorStore
      .getState()
      .setTabContent(groupId, "tab-close", "During confirmation");
    confirm("save");
    await expect(closing).resolves.toBe(true);
    expect(saveAs).toHaveBeenCalledWith("During confirmation", "关闭测试");
  });

  it("keeps newer edits open when the follow-up write fails", async () => {
    seedTab(null, "Before");
    const groupId = useEditorStore.getState().activeGroupId;
    saveAs.mockImplementationOnce(async () => {
      useEditorStore.getState().setTabContent(groupId, "tab-close", "Newer");
      return {
        code: CodeResult.Success,
        data: { filePath: "C:/notes/saved-draft.md" },
      };
    });
    writeFile.mockRejectedValueOnce(new Error("write failed"));
    await expect(closeEditorTab(groupId, "tab-close")).resolves.toBe(false);
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      content: "Newer",
      isDirty: true,
    });
    editorSaveCoordinator.cancel("C:/notes/saved-draft.md");
  });
});
