import { describe, expect, it } from "vitest";
import { mergeDocumentEdits } from "./document-merge";

describe("mergeDocumentEdits", () => {
  it.each([
    ["1", "12", "13"],
    ["1", "21", "31"],
    ["| 1 |", "| 21 |", "| 13 |"],
    ["100 元", "900 元", "101 元"],
    ["1.5", "2.5", "1.6"],
    ["-1234", "-234", "-123"],
    ["８", "１８", "８９"],
    ["👩‍💻", "👨‍💻", "👩‍🎨"],
    ["a\u0301\u0308", "b\u0301\u0308", "a\u0301\u0300"],
    ["1", "", "13"],
    ["| 1 |", "|  |", "| 13 |"],
    ["今天", "今天上午", "今天下午"],
    ["🙂", "🙃", "😃"],
    ["BETA", "BETA-main", "BETA-source"],
    ["abc", "axc", "ayc"],
  ])(
    "keeps both versions of an ambiguous edit to %s for conflict resolution",
    (base, a, b) => {
      expect(mergeDocumentEdits(base, a, b)).toBeNull();
      expect(mergeDocumentEdits(base, b, a)).toBeNull();
    },
  );

  it.each([
    ["a", "a", "ab", "ab"],
    ["1", "12", "12", "12"],
    ["", "新增", "", "新增"],
    ["abc", "Axbc", "abYc", "AxbYc"],
    ["A1B", "X1B", "A1Y", "X1Y"],
    ["1 2", "3 2", "1 4", "3 4"],
    ["| 1 | 2 |", "| 21 | 2 |", "| 1 | 23 |", "| 21 | 23 |"],
    ["🙂👩‍💻", "🙃👩‍💻", "🙂👨‍💻", "🙃👨‍💻"],
    [
      "# A\r\n\r\n| 1 |",
      "# B\r\n\r\n| 1 |",
      "# A\r\n\r\n| 13 |",
      "# B\r\n\r\n| 13 |",
    ],
  ])(
    "merges independent edits to %s in either order",
    (base, a, b, expected) => {
      expect(mergeDocumentEdits(base, a, b)).toBe(expected);
      expect(mergeDocumentEdits(base, b, a)).toBe(expected);
    },
  );
});
