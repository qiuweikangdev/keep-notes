import { describe, expect, it } from "vitest";

import {
  createTextMatcher,
  findTextMatches,
  getSteppedMatchIndex,
  replaceAllTextMatches,
  replaceTextMatch,
} from "./find-in-file";

describe("find-in-file", () => {
  it("reuses a compiled pattern without carrying offsets into the next block", () => {
    const match = createTextMatcher("(?:|文)", {
      useRegex: true,
      wholeWord: true,
    });
    expect(match?.("😀 文")).toEqual([{ start: 3, end: 4 }]);
    expect(match?.("文")).toEqual([{ start: 0, end: 1 }]);
    expect(createTextMatcher("[", { useRegex: true })).toBeNull();
  });

  it("finds case-insensitive literal matches by default", () => {
    expect(findTextMatches("Note note NOTE", "note")).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 9 },
      { start: 10, end: 14 },
    ]);
  });

  it("honors match case and whole word options", () => {
    expect(
      findTextMatches("cat category Cat", "cat", {
        matchCase: true,
        wholeWord: true,
      }),
    ).toEqual([{ start: 0, end: 3 }]);
  });

  it("matches whole Chinese words without splitting longer words or accents", () => {
    const options = { wholeWord: true };
    expect(findTextMatches("中文 笔记 中文，中文名", "中文", options)).toEqual([
      { start: 0, end: 2 },
      { start: 6, end: 8 },
    ]);
    expect(findTextMatches("e\u0301", "e", options)).toEqual([]);
    expect(
      findTextMatches("😀 文", "(?:|文)", { ...options, useRegex: true }),
    ).toEqual([{ start: 3, end: 4 }]);
  });

  it("supports regular expression searches", () => {
    expect(
      findTextMatches("todo-1 todo-20 done", String.raw`todo-\d+`, {
        useRegex: true,
      }),
    ).toEqual([
      { start: 0, end: 6 },
      { start: 7, end: 14 },
    ]);
  });

  it("returns no matches for empty or invalid searches", () => {
    expect(findTextMatches("abc", "")).toEqual([]);
    expect(findTextMatches("abc", "[", { useRegex: true })).toEqual([]);
  });

  it("steps through matches with wraparound", () => {
    expect(getSteppedMatchIndex(-1, 3, 1)).toBe(0);
    expect(getSteppedMatchIndex(2, 3, 1)).toBe(0);
    expect(getSteppedMatchIndex(0, 3, -1)).toBe(2);
    expect(getSteppedMatchIndex(0, 0, 1)).toBe(-1);
  });

  it("replaces the selected match and all matches", () => {
    const matches = findTextMatches("one two one", "one");

    expect(replaceTextMatch("one two one", matches[1], "three")).toBe(
      "one two three",
    );
    expect(replaceAllTextMatches("one two one", matches, "three")).toBe(
      "three two three",
    );
  });
});
