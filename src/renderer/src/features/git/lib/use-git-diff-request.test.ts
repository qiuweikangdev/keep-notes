import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useDiffStore } from "@/store/diff.store";
import { useGitDiffRequest } from "./use-git-diff-request";

afterEach(() => {
  cleanup();
  useDiffStore.getState().closeDiff();
});

it("expires pending file comparisons on a new click, scope change or unmount", () => {
  const { result, rerender, unmount } = renderHook(
    (branch: string) => useGitDiffRequest("/notes", branch, "changes", ""),
    { initialProps: "main" },
  );
  const first = result.current();
  const second = result.current();
  expect(first()).toBe(false);
  expect(second()).toBe(true);
  rerender("next");
  expect(second()).toBe(false);
  const third = result.current();
  unmount();
  expect(third()).toBe(false);
});

it("ignores a late history comparison after reopening the same path from another entry", () => {
  const { result } = renderHook(() =>
    useGitDiffRequest("/notes", "main", "history", "a"),
  );
  const { openDiff, closeDiff } = useDiffStore.getState();
  openDiff("note.md", "", "", { source: "history" });
  const current = result.current();
  expect(current()).toBe(true);
  closeDiff();
  openDiff("note.md", "HEAD", "WORKTREE");
  expect(current()).toBe(false);
});
