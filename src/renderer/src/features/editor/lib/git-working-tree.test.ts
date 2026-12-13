import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore } from "@/store/editor.store";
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
      expect(writeFile).toHaveBeenCalledExactlyOnceWith(path, "latest");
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
