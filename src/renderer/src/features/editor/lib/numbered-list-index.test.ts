import { BlockNoteEditor } from "@blocknote/core";
import { describe, expect, it } from "vitest";
import { editorSchema } from "./blocknote-schema";
import {
  parseMarkdown,
  preserveMarkdownSource,
  serializeMarkdown,
} from "./markdown";

describe("numbered list starts", () => {
  it("counts nested zero-based groups independently of outer numbering", async () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    const element = document.createElement("div");
    editor.mount(element);
    try {
      const source = "9. 外层\n\n   0. 内层\n   1. 内层二\n10. 末项\n";
      editor.replaceBlocks(
        editor.document,
        await parseMarkdown(editor, source),
      );
      const indices = () =>
        Array.from(
          element.querySelectorAll('[data-content-type="numberedListItem"]'),
          (node) => node.getAttribute("data-index"),
        );
      expect(indices()).toEqual(["9", "0", "1", "10"]);
      expect(await serializeMarkdown(editor, editor.document)).toBe(source);
      editor.transact((tr) => tr.insertText("字", 3));
      expect(indices()).toEqual(["9", "0", "1", "10"]);
    } finally {
      editor.unmount();
    }
  });
  it.each([0, 1, 9, 99])(
    "displays the first value %i and its successors after editing",
    async (start) => {
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      const element = document.createElement("div");
      editor.mount(element);
      try {
        const source = Array.from(
          { length: 26 },
          (_item, index) => `${start + index}. 项目${index}\n`,
        ).join("");
        editor.replaceBlocks(
          editor.document,
          await parseMarkdown(editor, source),
        );
        const indices = () =>
          Array.from(
            element.querySelectorAll('[data-content-type="numberedListItem"]'),
            (node) => node.getAttribute("data-index"),
          );
        const expected = Array.from({ length: 26 }, (_item, index) =>
          String(start + index),
        );
        expect(indices()).toEqual(expected);
        const baseline = await serializeMarkdown(editor, editor.document);
        expect(baseline).toBe(source);
        editor.updateBlock(editor.document[1], { content: "修改" });
        const edited = await serializeMarkdown(editor, editor.document);
        expect(preserveMarkdownSource(source, baseline, edited)).toBe(
          source.replace("项目1\n", "修改\n"),
        );
        expect(indices()).toEqual(expected);
        editor.removeBlocks([editor.document[0]]);
        expect(indices().slice(0, 3)).toEqual(["1", "2", "3"]);
      } finally {
        editor.unmount();
      }
    },
  );
});
