import { BlockNoteEditor } from "@blocknote/core";
import { describe, expect, it } from "vitest";
import { editorSchema, normalizeInlineCodeMarkers } from "./blocknote-schema";
import { parseMarkdown, serializeMarkdown } from "./markdown";

describe("literal Markdown entered as plain text", () => {
  it.each([
    "  空 格  ",
    "    段首缩进",
    "# 标题",
    "33. 列表",
    "2) item",
    "- [ ] 任务",
    "+ 一级",
    "> 引用",
    "---",
    "**字面星号**",
    "*斜体*",
    "_斜体_",
    "~~删除~~",
    "[示例](a.md)",
    "![图](a.png)",
    "<br>",
    "<br />",
    "https://example.org/",
    "\\*",
    "&#60;br>",
    "`反引号`",
  ])("keeps %s in a paragraph through two cold loads", async (text) => {
    const editor = BlockNoteEditor.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: [{ type: "text", text, styles: {} }] },
      ],
    });
    const saved = await serializeMarkdown(editor, editor.document);
    for (let round = 0; round < 2; round++) {
      const fresh = BlockNoteEditor.create({ schema: editorSchema });
      fresh.replaceBlocks(fresh.document, await parseMarkdown(fresh, saved));
      normalizeInlineCodeMarkers(fresh);
      expect(fresh.document).toHaveLength(1);
      expect(fresh.document[0]).toMatchObject({
        type: "paragraph",
        content: [{ type: "text", text }],
      });
      expect(fresh.document[0].content).toEqual([
        {
          type: "text",
          text,
          styles: text.includes("`") ? { literalBacktick: true } : {},
        },
      ]);
      expect(await serializeMarkdown(fresh, fresh.document)).toBe(saved);
    }
  });

  it.each([
    "<br>",
    "  内容  ",
    "**abc**",
    "[x](y)",
    "~~删除~~",
    "A|B",
    "  &#32;  ",
    "`ab`",
  ])(
    "distinguishes literal cell content %s from Markdown syntax",
    async (text) => {
      const editor = BlockNoteEditor.create({
        schema: editorSchema,
        initialContent: [
          {
            type: "table",
            content: {
              type: "tableContent",
              headerRows: 1,
              rows: [{ cells: ["列", "值"] }, { cells: ["甲", text] }],
            },
          },
        ],
      });
      const saved = await serializeMarkdown(editor, editor.document);
      const reopened = await parseMarkdown(editor, saved);
      expect(reopened[0].content).toMatchObject({
        rows: [{}, { cells: [{}, { content: [{ type: "text", text }] }] }],
      });
      expect(await serializeMarkdown(editor, reopened)).toBe(saved);
    },
  );

  it("keeps true formatting, links, code and line breaks distinct from their examples", async () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    const source =
      "**重点** [示例](a.md) `&#32;`\n\n<br />\n\n```text\n&#60;br>\n```\n";
    const blocks = await parseMarkdown(editor, source);
    const saved = await serializeMarkdown(editor, blocks);
    expect(saved).toContain("**重点**");
    expect(saved).toContain("[示例](a.md)");
    expect(saved).toContain("`&#32;`");
    expect(saved).toContain("<br />");
    expect(saved).toContain("```text\n&#60;br>\n```");
  });
});
