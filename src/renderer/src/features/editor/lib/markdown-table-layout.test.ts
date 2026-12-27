import { BlockNoteEditor } from "@blocknote/core";
import { TextSelection } from "@tiptap/pm/state";
import { addRowAfter, addRowBefore } from "@tiptap/pm/tables";
import { closeHistory } from "@tiptap/pm/history";
import { describe, expect, it } from "vitest";
import { editorSchema } from "./blocknote-schema";
import {
  parseMarkdown,
  serializeMarkdown,
  preserveMarkdownSource,
} from "./markdown";

describe("persistent rich table layout", () => {
  it.each([
    ["before", addRowBefore],
    ["after", addRowAfter],
  ] as const)(
    "inherits column alignment when inserting %s a row and undoes in one step",
    async (_name, command) => {
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      editor.mount(document.createElement("div"));
      try {
        const source =
          "| 编号 | 属性 | 价格 |\n| :--- | :---: | ---: |\n| 甲 | 中 | 12 |\n| 乙 | 空 | 34 |\n";
        editor.replaceBlocks(
          editor.document,
          await parseMarkdown(editor, source),
        );
        const base = await serializeMarkdown(editor, editor.document);
        let pos = -1;
        editor.prosemirrorState.doc.descendants((node, offset) => {
          if (node.isText && node.text === "中") pos = offset;
        });
        editor.transact((tr) =>
          closeHistory(tr).setSelection(TextSelection.create(tr.doc, pos)),
        );
        expect(editor.exec(command)).toBe(true);
        const model = editor.document[0].content;
        expect(model).toMatchObject({
          rows: Array.from({ length: 4 }, () => ({
            cells: ["left", "center", "right"].map((textAlignment) => ({
              props: { textAlignment },
            })),
          })),
        });
        const edited = await serializeMarkdown(editor, editor.document);
        const saved = preserveMarkdownSource(source, base, edited);
        expect(saved).not.toContain("keep-notes:rich-block");
        expect((await parseMarkdown(editor, saved))[0].content).toEqual(model);
        editor.undo();
        expect(await serializeMarkdown(editor, editor.document)).toBe(base);
        editor.redo();
        expect(await serializeMarkdown(editor, editor.document)).toBe(edited);
        expect(saved).toContain("| :--- | :---: | ---: |");
        expect(saved).toContain("| 甲 | 中 | 12 |");
        expect(saved).toContain("|  |  |  |");
      } finally {
        editor.unmount();
      }
    },
  );

  it.each([
    { underline: true },
    { textColor: "red" },
    { backgroundColor: "red" },
    { bold: true },
  ] as const)(
    "round-trips a styled cell %j without resizing columns",
    async (styles) => {
      const editor = BlockNoteEditor.create({
        schema: editorSchema,
        initialContent: [
          {
            type: "table",
            content: {
              type: "tableContent",
              headerRows: 1,
              rows: [
                { cells: ["A", "B"] },
                {
                  cells: [
                    {
                      type: "tableCell",
                      content: [{ type: "text", text: "one", styles }],
                    },
                    { type: "tableCell", content: "two" },
                  ],
                },
              ],
            },
          },
        ],
      });
      const saved = await serializeMarkdown(editor, editor.document);
      expect(saved.includes("keep-notes:rich-block")).toBe(!("bold" in styles));
      const reopened = await parseMarkdown(editor, saved);
      expect(reopened[0].content).toEqual(editor.document[0].content);
    },
  );
  it.each(["widths", "cellAlignment"] as const)(
    "retains %s after repeated reopening",
    async (layout) => {
      const editor = BlockNoteEditor.create({
        schema: editorSchema,
        initialContent: [
          {
            type: "table",
            content: {
              type: "tableContent",
              headerRows: 1,
              columnWidths: layout === "widths" ? [240, 120] : undefined,
              rows: [
                { cells: ["A", "B"] },
                {
                  cells: [
                    {
                      type: "tableCell",
                      content: "one",
                      props: {
                        textAlignment:
                          layout === "cellAlignment" ? "right" : "left",
                      },
                    },
                    { type: "tableCell", content: "two" },
                  ],
                },
              ],
            },
          },
        ],
      });
      let blocks = editor.document;
      for (let round = 0; round < 3; round++) {
        const saved = await serializeMarkdown(editor, blocks);
        blocks = await parseMarkdown(editor, saved);
        expect(blocks[0].content).toEqual(editor.document[0].content);
      }
    },
  );

  it("keeps ordinary whole-column alignment as a GFM table", async () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    const blocks = await parseMarkdown(
      editor,
      "| A | B |\n| --- | ---: |\n| one | two |\n",
    );
    const saved = await serializeMarkdown(editor, blocks);
    expect(saved).not.toContain("keep-notes:rich-block");
    expect((await parseMarkdown(editor, saved))[0].content).toEqual(
      blocks[0].content,
    );
  });
});
