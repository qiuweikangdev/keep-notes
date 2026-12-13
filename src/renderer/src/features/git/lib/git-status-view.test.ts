import { describe, expect, it } from "vitest";
import type { GitStatus } from "@/types";
import {
  buildGitFileTree,
  buildGitStatusView,
  getGitStatusBadge,
  getVisibleGitFilePaths,
} from "./git-status-view";

const baseStatus: GitStatus = {
  current: "main",
  tracking: "origin/main",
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
};

describe("git-status-view", () => {
  it("keeps partial staging, path aliases, and the original row for each normalized path", () => {
    const files = [
      { path: "docs/changed.md", index: "M", working_dir: "D" },
      { path: "docs\\changed.md", index: "M", working_dir: " " },
      { path: "copied.md", index: "C", working_dir: " " },
      { path: "new.md", index: "?", working_dir: "?" },
    ];
    const view = buildGitStatusView({
      ...baseStatus,
      staged: ["docs\\changed.md", "copied.md"],
      modified: ["docs/changed.md", "other.md"],
      files,
    });
    expect(view.allFilePaths).toEqual([
      "docs\\changed.md",
      "copied.md",
      "other.md",
      "new.md",
    ]);
    expect(view.stagedFilePaths).toEqual(["docs\\changed.md", "copied.md"]);
    expect(view.unstagedFilePaths).toEqual([
      "docs\\changed.md",
      "other.md",
      "new.md",
    ]);
    expect(view.rawStatusByPath.get("docs/changed.md")).toBe(files[0]);
    expect(view.fileBadgeMap.get("docs\\changed.md")?.label).toBe("M");
    expect(view.fileBadgeMap.get("docs/changed.md")?.label).toBe("M");
    expect(view.fileBadgeMap.get("copied.md")?.label).toBe("C");
    expect(view).toMatchObject({
      modifiedCount: 2,
      addedCount: 1,
      deletedCount: 0,
    });
  });

  it("keeps badge priority independent of path order and excludes rename sources from new rows", () => {
    const status = {
      ...baseStatus,
      modified: ["conflict", "deleted", "added", "renamed", "modified"],
      created: ["deleted", "added", "renamed"],
      renamed: [
        { from: "old", to: "renamed" },
        { from: "prior", to: "deleted" },
      ],
      conflicted: ["conflict"],
      deleted: ["deleted", "conflict"],
    };
    const view = buildGitStatusView(status);
    expect(view.allFilePaths).toEqual(status.modified);
    expect(
      view.allFilePaths.map((path) => view.fileBadgeMap.get(path)?.label),
    ).toEqual(["U", "D", "A", "R", "M"]);
    expect(getGitStatusBadge(status, "old")?.label).toBe("R");
    expect(view).toMatchObject({
      modifiedCount: 1,
      addedCount: 1,
      deletedCount: 1,
    });
  });

  it("reuses trees within a snapshot only and keeps identically named subfolders separate", () => {
    const status = {
      ...baseStatus,
      modified: ["a/sub/note.md", "b/sub/note.md", "a\\sub\\note.md"],
    };
    const view = buildGitStatusView(status);
    const tree = view.getFileTree("unstaged");
    expect(tree).toBe(view.getFileTree("unstaged"));
    expect(tree.map((dir) => dir.children[0].children[0].path)).toEqual(
      status.modified.slice(0, 2),
    );
    expect(view.getFileTree("staged")).toEqual([]);
    expect(buildGitStatusView(null).getFileTree("unstaged")).toEqual([]);
    expect(
      buildGitStatusView({ ...status, modified: [] }).allFilePaths,
    ).toEqual([]);
  });

  it("deduplicates visible files and keeps folders before files", () => {
    const paths = getVisibleGitFilePaths({
      ...baseStatus,
      staged: ["docs/readme.md", "docs/guide/install.md"],
      modified: ["docs/readme.md"],
      deleted: ["app.ts"],
      not_added: ["docs/guide/intro.md"],
    });

    expect(paths).toEqual([
      "docs/readme.md",
      "docs/guide/install.md",
      "docs/guide/intro.md",
      "app.ts",
    ]);

    expect(buildGitFileTree(paths)).toEqual([
      {
        name: "docs",
        path: "docs",
        isFile: false,
        children: [
          {
            name: "guide",
            path: "docs/guide",
            isFile: false,
            children: [
              {
                name: "install.md",
                path: "docs/guide/install.md",
                isFile: true,
                children: [],
              },
              {
                name: "intro.md",
                path: "docs/guide/intro.md",
                isFile: true,
                children: [],
              },
            ],
          },
          {
            name: "readme.md",
            path: "docs/readme.md",
            isFile: true,
            children: [],
          },
        ],
      },
      {
        name: "app.ts",
        path: "app.ts",
        isFile: true,
        children: [],
      },
    ]);
  });

  it("maps git status arrays to compact badges", () => {
    const status: GitStatus = {
      ...baseStatus,
      modified: ["changed.md"],
      created: ["created.md"],
      not_added: ["new.md"],
      deleted: ["removed.md"],
      renamed: [{ from: "old.md", to: "renamed.md" }],
      conflicted: ["conflict.md"],
    };

    expect(getGitStatusBadge(status, "changed.md")?.label).toBe("M");
    expect(getGitStatusBadge(status, "created.md")?.label).toBe("A");
    expect(getGitStatusBadge(status, "new.md")?.label).toBe("A");
    expect(getGitStatusBadge(status, "removed.md")?.label).toBe("D");
    expect(getGitStatusBadge(status, "renamed.md")?.label).toBe("R");
    expect(getGitStatusBadge(status, "conflict.md")?.label).toBe("U");
  });
});
