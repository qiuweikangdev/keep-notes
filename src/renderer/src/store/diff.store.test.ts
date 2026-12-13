import { afterEach, expect, it } from "vitest";
import { useDiffStore } from "./diff.store";

afterEach(() => {
  useDiffStore.getState().closeDiff();
});

it("keeps a staged comparison separate from live worktree updates", () => {
  const { openDiff, closeDiff, updateContent } = useDiffStore.getState();
  openDiff("note.md", "HEAD", "INDEX", { source: "staged" });
  updateContent("HEAD", "LOCAL");
  expect(useDiffStore.getState()).toMatchObject({
    source: "staged",
    oldContent: "HEAD",
    newContent: "INDEX",
  });
  closeDiff();
  openDiff("note.md", "INDEX", "LOCAL");
  updateContent("INDEX", "NEWER");
  expect(useDiffStore.getState()).toMatchObject({
    source: "worktree",
    newContent: "NEWER",
  });
});
