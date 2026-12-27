import { BlockNoteEditor } from "@blocknote/core";
import { closeHistory } from "@tiptap/pm/history";
import { describe, expect, it } from "vitest";
import { editorSchema } from "./blocknote-schema";
import {
  parseMarkdown,
  preserveMarkdownSource,
  serializeMarkdown,
} from "./markdown";

describe("inline images in Markdown tables", () => {
  it("distinguishes a cell line break from code and a literal tag in the same table", async () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    const [table] = await parseMarkdown(
      editor,
      "| 预览 | 例子 |\n| --- | --- |\n| ![图片](x.png) | 早<br>晚 |\n| `<br>` | &#60;br> |\n",
    );
    expect(table.content).toMatchObject({
      rows: [
        {},
        { cells: [{}, { content: [{ text: "早\n晚" }] }] },
        {
          cells: [
            { content: [{ text: "<br>", styles: { code: true } }] },
            { content: [{ text: "<br>" }] },
          ],
        },
      ],
    });
    const saved = await serializeMarkdown(editor, [table]);
    expect(
      (await parseMarkdown(editor, saved))[0].content,
      JSON.stringify(saved),
    ).toEqual(table.content);
  });

  it.each([":---", "---"])(
    "retains the image and title, and allows an intentional deletion (%s)",
    async (alignment) => {
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      const syntax = '![图示](./x.png "说明")';
      const source = `# 原题\n\n| A | B |\n| ${alignment} | ---: |\n| 甲 | ${syntax} |\n| 乙 | \`![demo](file.png)\` |\n`;
      const initial = await parseMarkdown(editor, source);
      expect(initial[1].content).toMatchObject({
        rows: [
          {},
          {
            cells: [
              {},
              {
                props: { textAlignment: "right" },
                content: [
                  {
                    type: "inlineImage",
                    props: { url: "./x.png", alt: "图示", title: "说明" },
                  },
                ],
              },
            ],
          },
          {
            cells: [
              {},
              {
                content: [
                  {
                    type: "text",
                    styles: { code: true },
                    text: "![demo](file.png)",
                  },
                ],
              },
            ],
          },
        ],
      });
      editor.mount(document.createElement("div"));
      try {
        editor.replaceBlocks(editor.document, initial);
        const baseline = await serializeMarkdown(editor, editor.document);
        expect(baseline).toContain(syntax);
        editor.updateBlock(editor.document[0], { content: "新题" });
        const edited = await serializeMarkdown(editor, editor.document);
        const next = preserveMarkdownSource(source, baseline, edited);
        expect(next).toBe(source.replace("原题", "新题"));
        const fresh = BlockNoteEditor.create({ schema: editorSchema });
        expect((await parseMarkdown(fresh, next))[1].content).toEqual(
          initial[1].content,
        );

        let pos = -1;
        editor.prosemirrorState.doc.descendants((node, offset) => {
          if (node.type.name === "inlineImage") pos = offset;
        });
        expect(pos).toBeGreaterThan(0);
        editor.transact((tr) => closeHistory(tr).delete(pos, pos + 1));
        const deleted = await serializeMarkdown(editor, editor.document);
        const saved = preserveMarkdownSource(next, edited, deleted);
        expect(saved).not.toContain("x.png");
        expect(saved).toContain("![demo](file.png)");
        editor.undo();
        expect(await serializeMarkdown(editor, editor.document)).toBe(edited);
        const restored = preserveMarkdownSource(
          saved,
          deleted,
          await serializeMarkdown(editor, editor.document),
        );
        expect(restored).toBe(next);
      } finally {
        editor.unmount();
      }
    },
  );
});
