import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { CodeResult } from "@/types";
import { GIT_STATUS_CHANGE_EVENT } from "@/features/git/lib/git-status-change";
import {
  useEditorStore,
  type EditorPanelGroup,
  type EditorTab,
} from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";
import {
  editorCache,
  editorSaveCoordinator,
  registerEditorChangeFlusher,
} from "./editor-runtime";
import {
  checkFileDiscard,
  discardEditorFiles,
  discardFileChanges,
} from "./discard-file-changes";

function createEditorTab(
  id: string,
  filePath: string,
  content: string,
): EditorTab {
  return {
    id,
    filePath,
    pendingFilePath: null,
    content,
    wordCount: content.length,
    isDirty: true,
    reloadKey: 0,
    mode: "source",
    loadStatus: "ready",
    saveStatus: "dirty",
    errorMessage: null,
    parseErrorMessage: null,
    scrollTop: 0,
  };
}

describe("discardFileChanges", () => {
  const discard = vi.fn();
  beforeEach(() => {
    useTreeStore.setState({ treeRoot: { key: "/notes", title: "notes" } });
    Object.defineProperty(window, "gitAPI", {
      configurable: true,
      value: { discardWorkingTreeFiles: discard },
    });
    discard.mockReset().mockImplementation(async (_dir, files: string[]) => ({
      code: CodeResult.Success,
      data: { restored: files, deleted: [], failed: [] },
    }));
  });
  afterEach(() => {
    for (const path of editorSaveCoordinator.getPendingPaths())
      editorSaveCoordinator.cancel(path);
  });

  it.each([
    ["M", " ", "unchanged"],
    ["A", " ", "unchanged"],
    ["M", "M", "changed"],
    [" ", "D", "changed"],
    ["?", "?", "untracked"],
  ])(
    "checks worktree status %s%s against the index without discarding",
    async (index, working_dir, expected) => {
      const tab = createEditorTab("tab", "/notes/file.md", "saved\r\n");
      useEditorStore.setState({
        panelGroups: [
          {
            id: "group",
            activeTabId: "tab",
            direction: "horizontal",
            tabs: [tab],
          },
        ],
      });
      const reader = {
        getGitStatus: vi.fn().mockResolvedValue({
          code: CodeResult.Success,
          data: {
            files: [{ path: "file.md", index, working_dir }],
            modified: ["file.md"],
            staged: ["file.md"],
            not_added: [],
            deleted: [],
          },
        }),
        getFileHeadContent: vi
          .fn()
          .mockResolvedValue({ code: CodeResult.Success, data: "saved\n" }),
      };
      expect(await checkFileDiscard("/notes", tab.filePath!, reader)).toBe(
        expected,
      );
      if (expected === "unchanged")
        expect(reader.getFileHeadContent).toHaveBeenCalledWith(
          "/notes",
          "file.md",
          "INDEX",
        );
      else expect(reader.getFileHeadContent).not.toHaveBeenCalled();
      expect(discard).not.toHaveBeenCalled();
    },
  );

  it("checks pending content including an empty draft without canceling or saving it", async () => {
    const path = "/notes/file.md";
    const tab = createEditorTab("tab", path, "saved");
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group",
          activeTabId: "tab",
          direction: "horizontal",
          tabs: [tab],
        },
      ],
    });
    const reader = {
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          files: [],
          staged: [],
          not_added: ["File.md"],
          modified: [],
          deleted: [],
        },
      }),
      getFileHeadContent: vi
        .fn()
        .mockResolvedValue({ code: CodeResult.Success, data: "saved" }),
    };
    expect(await checkFileDiscard("/notes", path, reader)).toBe("unchanged");
    editorSaveCoordinator.schedule(path, "");
    expect(await checkFileDiscard("/notes", path, reader)).toBe("changed");
    expect(editorSaveCoordinator.getPendingContent(path)).toBe("");
    expect(discard).not.toHaveBeenCalled();
  });

  it("does not discard or report a clean file when Git cannot read the status or index", async () => {
    const tab = createEditorTab("tab", "/notes/file.md", "");
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group",
          activeTabId: "tab",
          direction: "horizontal",
          tabs: [tab],
        },
      ],
    });
    const electron = {
      getGitStatus: vi
        .fn()
        .mockRejectedValueOnce(new Error("unavailable"))
        .mockResolvedValue({
          code: CodeResult.Success,
          data: {
            files: [],
            staged: [],
            not_added: [],
            modified: [],
            deleted: [],
          },
        }),
      getFileHeadContent: vi.fn().mockResolvedValue({ code: CodeResult.Fail }),
      discardWorkingTreeFiles: discard,
    };
    expect(await checkFileDiscard("/notes", "file.md", electron)).toBe("error");
    expect(await discardFileChanges("/notes", "file.md", electron)).toEqual({
      success: false,
    });
    expect(discard).not.toHaveBeenCalled();
  });

  it("restores an image without decoding it into the Markdown cache", async () => {
    useEditorStore.setState({ panelGroups: [] });
    const readFile = vi.fn();
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { readFile },
    });
    const electron = {
      getGitStatus: vi.fn().mockResolvedValue({ code: CodeResult.Success }),
      getFileHeadContent: vi.fn(),
      discardWorkingTreeFiles: vi.fn(discardEditorFiles),
    };
    expect(
      await discardFileChanges(
        "/notes",
        "/notes/attachments/icon.ico",
        electron,
        { skipChangeCheck: true },
      ),
    ).toEqual({ success: true });
    expect(electron.discardWorkingTreeFiles).toHaveBeenCalledWith("/notes", [
      "attachments/icon.ico",
    ]);
    expect(discard).toHaveBeenCalledWith("/notes", ["attachments/icon.ico"]);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("returns noChanges without discarding when git status has no matching file", async () => {
    useEditorStore.setState({ panelGroups: [] });
    const electron = {
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "",
          files: [],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: [],
          modified: [],
          deleted: [],
          renamed: [],
          staged: [],
          conflicted: [],
        },
      }),
      discardWorkingTreeFiles: vi.fn(discardEditorFiles),
    } as unknown as Parameters<typeof discardFileChanges>[2];

    const result = await discardFileChanges(
      "/notes",
      "/notes/readme.md",
      electron,
    );

    expect(result).toEqual({ success: true, noChanges: true });
    expect(electron.discardWorkingTreeFiles).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
  });

  it("skips the stale status precheck when a visible diff already confirmed changes", async () => {
    useEditorStore.setState({ panelGroups: [] });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        readFile: vi.fn().mockResolvedValue("# restored"),
      },
    });
    const electron = {
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "",
          files: [],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: [],
          modified: [],
          deleted: [],
          renamed: [],
          staged: [],
          conflicted: [],
        },
      }),
      discardWorkingTreeFiles: vi.fn(discardEditorFiles),
    } as unknown as Parameters<typeof discardFileChanges>[2];

    const statusChangeSpy = vi.fn();
    window.addEventListener(GIT_STATUS_CHANGE_EVENT, statusChangeSpy);
    const result = await discardFileChanges(
      "/notes",
      "/notes/readme.md",
      electron,
      { skipChangeCheck: true },
    );
    window.removeEventListener(GIT_STATUS_CHANGE_EVENT, statusChangeSpy);

    expect(result).toEqual({ success: true });
    expect(electron.discardWorkingTreeFiles).toHaveBeenCalledWith("/notes", [
      "readme.md",
    ]);
    expect(electron.getGitStatus).not.toHaveBeenCalled();
    expect(statusChangeSpy).toHaveBeenCalledOnce();
    expect((statusChangeSpy.mock.calls[0][0] as CustomEvent).detail).toEqual({
      repositoryRoot: "/notes",
    });
  });

  it("discards a dirty editor tab when the diff supplies a repository-relative path", async () => {
    const panelGroup: EditorPanelGroup = {
      id: "group-1",
      activeTabId: "tab-1",
      direction: "horizontal",
      tabs: [
        {
          id: "tab-1",
          filePath: "/notes/auth.md",
          pendingFilePath: null,
          content: "",
          wordCount: 0,
          isDirty: true,
          reloadKey: 0,
          mode: "source",
          loadStatus: "ready",
          saveStatus: "dirty",
          errorMessage: null,
          parseErrorMessage: null,
          scrollTop: 0,
        },
      ],
    };
    useEditorStore.setState({ panelGroups: [panelGroup] });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        readFile: vi.fn().mockResolvedValue("# restored"),
      },
    });
    const electron = {
      getFileHeadContent: vi
        .fn()
        .mockResolvedValue({ code: CodeResult.Success, data: "# restored" }),
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "",
          files: [],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: [],
          modified: [],
          deleted: [],
          renamed: [],
          staged: [],
          conflicted: [],
        },
      }),
      discardWorkingTreeFiles: vi.fn(discardEditorFiles),
    } as unknown as Parameters<typeof discardFileChanges>[2];

    editorSaveCoordinator.schedule("/notes/auth.md", "");
    discard.mockResolvedValueOnce({
      code: CodeResult.Fail,
      data: {
        unchanged: ["auth.md"],
        restored: [],
        deleted: [],
        failed: ["auth.md"],
      },
    });
    const result = await discardFileChanges("/notes", "auth.md", electron);
    expect(editorSaveCoordinator.hasPending("/notes/auth.md")).toBe(false);

    expect(result).toEqual({ success: true });
    expect(electron.discardWorkingTreeFiles).toHaveBeenCalledWith("/notes", [
      "auth.md",
    ]);
    expect(window.electronAPI.readFile).toHaveBeenCalledWith("/notes/auth.md");
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      filePath: "/notes/auth.md",
      content: "# restored",
      isDirty: false,
      saveStatus: "clean",
    });
  });

  it("discards editor content that differs from the index when dirty state and Git status are clean", async () => {
    const tab = createEditorTab(
      "tab-1",
      "/notes/aaa.md",
      "```javascript\nconst a = 1\n```\n\n222",
    );
    tab.isDirty = false;
    tab.saveStatus = "clean";
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group-1",
          activeTabId: tab.id,
          direction: "horizontal",
          tabs: [tab],
        },
      ],
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        readFile: vi.fn().mockResolvedValue("```javascript\nconst a = 1\n```"),
      },
    });
    const electron = {
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "",
          files: [],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: [],
          modified: [],
          deleted: [],
          renamed: [],
          staged: [],
          conflicted: [],
        },
      }),
      getFileHeadContent: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: "```javascript\nconst a = 1\n```",
      }),
      discardWorkingTreeFiles: vi.fn(discardEditorFiles),
    } as unknown as Parameters<typeof discardFileChanges>[2];

    discard.mockResolvedValueOnce({
      code: CodeResult.Fail,
      data: {
        unchanged: ["aaa.md"],
        restored: [],
        deleted: [],
        failed: ["aaa.md"],
      },
    });
    const result = await discardFileChanges(
      "/notes",
      "/notes/aaa.md",
      electron,
    );

    expect(result).toEqual({ success: true });
    expect(electron.discardWorkingTreeFiles).toHaveBeenCalledWith("/notes", [
      "aaa.md",
    ]);
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      content: "```javascript\nconst a = 1\n```",
      isDirty: false,
      saveStatus: "clean",
    });
  });

  it("restores a Windows tab that uses separators different from the repository root", async () => {
    const panelGroup: EditorPanelGroup = {
      id: "group-1",
      activeTabId: "tab-1",
      direction: "horizontal",
      tabs: [
        {
          id: "tab-1",
          filePath: "C:/notes/auth.md",
          pendingFilePath: null,
          content: "changed",
          wordCount: 7,
          isDirty: true,
          reloadKey: 0,
          mode: "source",
          loadStatus: "ready",
          saveStatus: "dirty",
          errorMessage: null,
          parseErrorMessage: null,
          scrollTop: 0,
        },
      ],
    };
    useEditorStore.setState({ panelGroups: [panelGroup] });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        readFile: vi.fn().mockResolvedValue("restored"),
      },
    });
    const electron = {
      getFileHeadContent: vi
        .fn()
        .mockResolvedValue({ code: CodeResult.Success, data: "# restored" }),
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "",
          files: [],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: [],
          modified: [],
          deleted: [],
          renamed: [],
          staged: [],
          conflicted: [],
        },
      }),
      discardWorkingTreeFiles: vi.fn(discardEditorFiles),
    } as unknown as Parameters<typeof discardFileChanges>[2];

    useTreeStore.setState({ treeRoot: { key: "C:\\notes", title: "notes" } });
    editorSaveCoordinator.schedule("C:/notes/auth.md", "changed");
    await discardFileChanges("C:\\notes", "auth.md", electron);

    expect(editorSaveCoordinator.hasPending("C:/notes/auth.md")).toBe(false);
    expect(window.electronAPI.readFile).toHaveBeenCalledWith(
      "C:\\notes\\auth.md",
    );
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      filePath: "C:/notes/auth.md",
      content: "restored",
      isDirty: false,
      saveStatus: "clean",
    });
  });

  it("does not delete a file that became untracked while confirming a restore", async () => {
    useEditorStore.setState({ panelGroups: [] });
    const electron = {
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          files: [],
          not_added: ["file.md"],
        },
      }),
      getFileHeadContent: vi.fn(),
      discardWorkingTreeFiles: discard,
    };
    expect(
      await discardFileChanges("/notes", "file.md", electron, {
        confirmedUntracked: false,
      }),
    ).toEqual({ success: false });
    expect(discard).not.toHaveBeenCalled();
  });

  it("keeps a differently-cased POSIX file untouched when an untracked file is discarded", async () => {
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group-1",
          activeTabId: "lowercase-tab",
          direction: "horizontal",
          tabs: [
            createEditorTab("uppercase-tab", "/notes/Auth.md", "keep me"),
            createEditorTab("lowercase-tab", "/notes/auth.md", "discard me"),
          ],
        },
      ],
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        readFile: vi.fn().mockRejectedValue(new Error("file deleted")),
      },
    });
    const electron = {
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "",
          files: [],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: ["auth.md"],
          modified: [],
          deleted: [],
          renamed: [],
          staged: [],
          conflicted: [],
        },
      }),
      discardWorkingTreeFiles: vi.fn(discardEditorFiles),
    } as unknown as Parameters<typeof discardFileChanges>[2];

    discard.mockResolvedValueOnce({
      code: CodeResult.Success,
      data: { restored: [], deleted: ["auth.md"], failed: [] },
    });
    await discardFileChanges("/notes", "auth.md", electron, {
      confirmedUntracked: true,
    });

    const [uppercaseTab, lowercaseTab] =
      useEditorStore.getState().panelGroups[0].tabs;
    expect(uppercaseTab).toMatchObject({
      filePath: "/notes/Auth.md",
      content: "keep me",
      isDirty: true,
    });
    expect(lowercaseTab).toMatchObject({
      filePath: null,
      content: "",
      isDirty: false,
    });
  });

  it("updates every split for successful files, preserving failed saves and skipping unopened files", async () => {
    const path = "/notes/shared.md";
    const failed = "/notes/failed.md";
    useEditorStore.setState({
      panelGroups: ["left", "right"].map((id) => ({
        id,
        activeTabId: id,
        direction: "horizontal",
        tabs: [
          createEditorTab(id, path, "stale"),
          createEditorTab(id + "-old", failed, "keep"),
        ],
      })),
    });
    const readFile = vi.fn().mockResolvedValue("index");
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { readFile },
    });
    editorCache.setContent(path, "stale");
    editorCache.setContent("/notes/closed.md", "expired");
    editorSaveCoordinator.schedule(failed, "keep");
    const unregister = registerEditorChangeFlusher("left", "left", async () => {
      editorSaveCoordinator.schedule(path, "rich draft");
    });
    discard.mockResolvedValueOnce({
      code: CodeResult.Fail,
      data: {
        restored: ["shared.md", "closed.md"],
        failed: ["failed.md"],
        deleted: [],
      },
    });
    try {
      const result = await discardEditorFiles("/notes", [
        "shared.md",
        "closed.md",
        "failed.md",
      ]);
      expect(result.code).toBe(CodeResult.Fail);
      expect(readFile).toHaveBeenCalledExactlyOnceWith(path);
      expect(editorCache.getContent(path)).toBe("index");
      expect(editorCache.getContent("/notes/closed.md")).toBeNull();
      expect(editorSaveCoordinator.hasPending(path)).toBe(false);
      expect(editorSaveCoordinator.getPendingContent(failed)).toBe("keep");
      for (const group of useEditorStore.getState().panelGroups) {
        expect(group.tabs[0]).toMatchObject({
          content: "index",
          isDirty: false,
        });
        expect(group.tabs[1]).toMatchObject({ content: "keep", isDirty: true });
      }
    } finally {
      unregister();
    }
  });

  it("preserves a draft and its pending write when a clean file cannot be read", async () => {
    const path = "/notes/clean.md";
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group",
          activeTabId: "tab",
          direction: "horizontal",
          tabs: [createEditorTab("tab", path, "draft")],
        },
      ],
    });
    editorSaveCoordinator.schedule(path, "draft");
    discard.mockResolvedValueOnce({
      code: CodeResult.Fail,
      data: {
        unchanged: ["clean.md"],
        restored: [],
        deleted: [],
        failed: ["clean.md"],
      },
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { readFile: vi.fn().mockRejectedValue(new Error("cannot read")) },
    });
    const result = await discardEditorFiles("/notes", ["clean.md"]);
    expect(result.code).toBe(CodeResult.Fail);
    expect(editorSaveCoordinator.getPendingContent(path)).toBe("draft");
    expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
      "draft",
    );
  });

  it("keeps a tracked document when rereading the restored version fails", async () => {
    const path = "/notes/unreadable.md";
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group",
          activeTabId: "tab",
          direction: "horizontal",
          tabs: [createEditorTab("tab", path, "draft")],
        },
      ],
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { readFile: vi.fn().mockRejectedValue(new Error("read failed")) },
    });
    const result = await discardEditorFiles("/notes", ["unreadable.md"]);
    expect(result.code).toBe(CodeResult.Fail);
    expect(useEditorStore.getState().panelGroups[0].tabs[0]).toMatchObject({
      content: "draft",
      filePath: path,
    });
  });

  it("waits for an in-flight editor save before restoring the Git version", async () => {
    let finishWrite: (() => void) | undefined;
    const writePromise = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group-1",
          activeTabId: "tab-1",
          direction: "horizontal",
          tabs: [
            {
              id: "tab-1",
              filePath: "/notes/auth.md",
              pendingFilePath: null,
              content: "stale edit",
              wordCount: 10,
              isDirty: true,
              reloadKey: 0,
              mode: "source",
              loadStatus: "ready",
              saveStatus: "saving",
              errorMessage: null,
              parseErrorMessage: null,
              scrollTop: 0,
            },
          ],
        },
      ],
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        writeFile: vi.fn().mockReturnValue(writePromise),
        readFile: vi.fn().mockResolvedValue("restored"),
      },
    });
    const electron = {
      getGitStatus: vi.fn().mockResolvedValue({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "",
          files: [],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: [],
          modified: ["auth.md"],
          deleted: [],
          renamed: [],
          staged: [],
          conflicted: [],
        },
      }),
      discardWorkingTreeFiles: vi.fn(discardEditorFiles),
    } as unknown as Parameters<typeof discardFileChanges>[2];

    editorSaveCoordinator.schedule("/notes/auth.md", "stale edit");
    const flushPromise = editorSaveCoordinator.flush("/notes/auth.md");
    const discardPromise = discardFileChanges("/notes", "auth.md", electron);

    try {
      await vi.waitFor(() => {
        expect(electron.getGitStatus).toHaveBeenCalled();
      });
      expect(discard).not.toHaveBeenCalled();

      finishWrite?.();
      await Promise.all([flushPromise, discardPromise]);

      expect(discard).toHaveBeenCalledWith("/notes", ["auth.md"]);
    } finally {
      finishWrite?.();
      await flushPromise;
      editorSaveCoordinator.cancel("/notes/auth.md");
    }
  });
});
