import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore } from "@/store/editor.store";
import { GIT_STATUS_CHANGE_EVENT } from "@/features/git/lib/git-status-change";
import { useTreeStore } from "@/store/tree.store";
import {
  backgroundEditorSaveCoordinator as background,
  editorSaveCoordinator as saves,
  registerEditorChangeFlusher,
} from "./editor-runtime";
import { flushGitWorkingTree } from "./git-working-tree";

describe("flushGitWorkingTree", () => {
  const writeFile = vi.fn();
  beforeEach(() => {
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: { writeFile },
    });
    writeFile.mockReset().mockResolvedValue(undefined);
    useTreeStore.setState({ treeRoot: { key: "/notes", title: "notes" } });
    useEditorStore.setState({ panelGroups: [] });
  });
  afterEach(() => {
    background.cancelAll();
    for (const path of saves.getPendingPaths()) saves.cancel(path);
  });

  it("notifies Git only after a successful write inside the current workspace", async () => {
    const notify = vi.fn();
    window.addEventListener(GIT_STATUS_CHANGE_EVENT, notify);
    try {
      const path = "/notes/dirty.md";
      saves.schedule(path, "new");
      writeFile.mockRejectedValueOnce(new Error("failed"));
      await saves.flush(path);
      for (const ignored of ["/notes-copy/dirty.md", "/notes/.git/index"]) {
        saves.schedule(ignored, "ignored");
        await saves.flush(ignored);
      }
      expect(notify).not.toHaveBeenCalled();
      await saves.flush(path);
      expect(notify).toHaveBeenCalledOnce();
      expect(notify.mock.calls[0][0].detail).toEqual({
        repositoryRoot: "/notes",
      });
    } finally {
      window.removeEventListener(GIT_STATUS_CHANGE_EVENT, notify);
    }
  });

  it("serializes the editor before staging only the requested file", async () => {
    const path = "/notes/a.md";
    const group = "group";
    useEditorStore.setState({
      panelGroups: [
        { id: group, activeTabId: "", direction: "horizontal", tabs: [] },
      ],
    });
    const id = useEditorStore.getState().addTab(group);
    useEditorStore.getState().beginTabLoad(group, id, path);
    useEditorStore.getState().completeTabLoad(group, id, path, "before");
    const release = registerEditorChangeFlusher(group, id, async () => {
      saves.schedule(path, "latest");
    });
    try {
      saves.schedule("/notes/b.md", "untouched");
      expect(await flushGitWorkingTree("/notes", ["a.md"])).toBe(true);
      expect(writeFile).toHaveBeenCalledExactlyOnceWith(
        path,
        "latest",
        "before",
      );
      expect(saves.hasPending("/notes/b.md")).toBe(true);
    } finally {
      release();
    }
  });

  it("waits for background serialization but skips unrelated workspaces", async () => {
    const path = "/notes/background.md";
    const release = vi.fn();
    background.track({
      path,
      getContent: () => "saved",
      release,
      flush: async () => {
        saves.schedule(path, "saved");
        return true;
      },
    });
    saves.schedule("/notes-other/a.md", "untouched");
    expect(await flushGitWorkingTree("/notes")).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    expect(writeFile).toHaveBeenCalledExactlyOnceWith(path, "saved");
  });

  it("stops when a write fails or the workspace changes mid-save", async () => {
    const path = "/notes/a.md";
    saves.schedule(path, "latest");
    writeFile.mockRejectedValueOnce(new Error("disk full"));
    expect(await flushGitWorkingTree("/notes")).toBe(false);
    expect(saves.hasPending(path)).toBe(true);
    writeFile.mockImplementationOnce(async () => {
      useTreeStore.setState({ treeRoot: { key: "/other", title: "other" } });
    });
    expect(await flushGitWorkingTree("/notes")).toBe(false);
  });
});
