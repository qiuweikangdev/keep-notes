import { BlockNoteEditor } from "@blocknote/core";
import { describe, expect, it } from "vitest";
import { editorSchema } from "./blocknote-schema";
import {
  parseMarkdown,
  preserveMarkdownSource,
  serializeMarkdown,
} from "./markdown";

describe("inline Markdown source metadata", () => {
  it("keeps escaped prose, inline examples and quoted diff lines during the same edit", async () => {
    const source = [
      "# Examples",
      "> [Example](https://example.org)",
      "\\# demo",
      "\\*demo\\*",
      "`![demo](a.png)`",
      "`<br />`",
      "> Intro\n>\n> ```diff\n> + new\n> - old\n> * test\n> ```",
      "Old\n",
    ].join("\n\n");
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    editor.replaceBlocks(editor.document, await parseMarkdown(editor, source));
    const baseline = await serializeMarkdown(editor, editor.document);
    editor.updateBlock(editor.document[7], { content: "Oldz" });
    const saved = preserveMarkdownSource(
      source,
      baseline,
      await serializeMarkdown(editor, editor.document),
    );
    expect(saved).toBe(source.replace("Old", "Oldz"));
    const fresh = BlockNoteEditor.create({ schema: editorSchema });
    const reopened = await parseMarkdown(fresh, saved);
    expect(reopened[2].type).toBe("paragraph");
    expect(reopened[4].content).toMatchObject([
      { text: "![demo](a.png)", styles: { code: true } },
    ]);
    expect(reopened[6].children[0].content).toMatchObject([
      { text: "+ new\n- old\n* test" },
    ]);
  });
  it.each(["List<T>", "a<b", "List`<T>`", "<span>demo</span>"])(
    "keeps heading and list structure around %s",
    async (value) => {
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      const blocks = await parseMarkdown(
        editor,
        "## " + value + "\n- **first**\n- next\n",
      );
      expect(blocks.map((block) => block.type)).toEqual([
        "heading",
        "bulletListItem",
        "bulletListItem",
      ]);
      expect(blocks[1].content).toMatchObject([
        { text: "first", styles: { bold: true } },
      ]);
      expect(blocks[0].content).toEqual(
        value.includes("`")
          ? [
              { type: "text", text: "List", styles: {} },
              { type: "text", text: "<T>", styles: { code: true } },
            ]
          : [{ type: "text", text: value, styles: {} }],
      );
    },
  );
  it("retains a table containing generic types after editing another paragraph", async () => {
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    const source =
      "| k | v |\n| --- | --- |\n| 1 | List<T> |\n| 2 | test |\n\nOld\n";
    const blocks = await parseMarkdown(editor, source);
    expect(blocks[0].content).toMatchObject({
      rows: [{}, { cells: [{}, { content: [{ text: "List<T>" }] }] }, {}],
    });
    const baseline = await serializeMarkdown(editor, blocks);
    const saved = preserveMarkdownSource(
      source,
      baseline,
      baseline.replace("Old", "New"),
    );
    expect(saved).toBe(source.replace("Old", "New"));
  });
  it.each([{ url: "new.png" }, { name: "updated" }])(
    "persists changes to a single image %j",
    async (props) => {
      const source = "![alt](orig.png)\n";
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      editor.replaceBlocks(
        editor.document,
        await parseMarkdown(editor, source),
      );
      const baseline = await serializeMarkdown(editor, editor.document);
      editor.updateBlock(editor.document[0], { type: "image", props });
      const edited = await serializeMarkdown(editor, editor.document);
      const saved = preserveMarkdownSource(source, baseline, edited);
      expect(saved).toBe(edited);
      expect((await parseMarkdown(editor, saved))[0]).toMatchObject({
        type: "image",
        props,
      });
    },
  );
  it.each([5200, 5400])(
    "keeps repeated image paragraphs across the diff limit (%i)",
    async (count) => {
      const source =
        "A ![a](a.png) B\n\nA ![b](b.png) B\n\n" +
        "x".repeat(count) +
        "\n\nOld\n";
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      editor.replaceBlocks(
        editor.document,
        await parseMarkdown(editor, source),
      );
      const baseline = await serializeMarkdown(editor, editor.document);
      editor.updateBlock(editor.document[3], { content: "New" });
      const saved = preserveMarkdownSource(
        source,
        baseline,
        await serializeMarkdown(editor, editor.document),
      );
      expect(saved).toBe(source.replace("Old", "New"));
    },
  );

  it("preserves a hidden inline image while editing adjacent text in a large file", async () => {
    const source = "A ![a](a.png) B\n\n" + "x".repeat(5400) + "\n";
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    editor.replaceBlocks(editor.document, await parseMarkdown(editor, source));
    const baseline = await serializeMarkdown(editor, editor.document);
    editor.updateBlock(editor.document[0], { content: "A  B!" });
    const saved = preserveMarkdownSource(
      source,
      baseline,
      await serializeMarkdown(editor, editor.document),
    );
    expect(saved).toBe(source.replace(" B", " B!"));
  });
  it.each(["\\# demo", "\\*demo\\*", "\\- demo", "\\[link\\](file.md)"])(
    "preserves escaped syntax while editing another paragraph: %s",
    async (literal) => {
      const source = literal + "\n\nOld\n";
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      editor.replaceBlocks(
        editor.document,
        await parseMarkdown(editor, source),
      );
      const baseline = await serializeMarkdown(editor, editor.document);
      const original = editor.document[0].content;
      editor.updateBlock(editor.document[1], { content: "New" });
      const saved = preserveMarkdownSource(
        source,
        baseline,
        await serializeMarkdown(editor, editor.document),
      );
      expect(saved).toBe(source.replace("Old", "New"));
      expect((await parseMarkdown(editor, saved))[0]).toMatchObject({
        type: "paragraph",
        content: original,
      });
    },
  );

  it("does not escape a new heading after deleting a literal heading example", () => {
    expect(
      preserveMarkdownSource(
        "\\# old\n\nText\n",
        "# old\n\nText\n",
        "# new\n\nText\n",
      ),
    ).toBe("# new\n\nText\n");
  });

  it.each(["![demo](a.png)", "<br />", "<br>"])(
    "keeps %s as literal inline code",
    async (text) => {
      const source = "`" + text + "`\n\nOld\n";
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      const blocks = await parseMarkdown(editor, source);
      expect(blocks[0]).toMatchObject({
        type: "paragraph",
        content: [{ text, styles: { code: true } }],
      });
      const baseline = await serializeMarkdown(editor, blocks);
      const saved = preserveMarkdownSource(
        source,
        baseline,
        baseline.replace("Old", "New"),
      );
      expect(saved).toBe(source.replace("Old", "New"));
    },
  );

  it.each(["small", "large"] as const)(
    "preserves images and link titles while editing another block (%s)",
    async (size) => {
      const padding =
        size === "large" ? "\n\n" + "Long paragraph. ".repeat(1300) : "";
      const source =
        'Before ![alt](./test.png) after\n\n[link](https://example.com "title")' +
        padding +
        "\n";
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      const blocks = await parseMarkdown(editor, source);
      const baseline = await serializeMarkdown(editor, blocks);
      const extra = await parseMarkdown(editor, "New content\n");
      const saved = preserveMarkdownSource(
        source,
        baseline,
        await serializeMarkdown(editor, [...blocks, ...extra]),
      );
      expect(saved).toContain("![alt](./test.png)");
      expect(saved).toContain('[link](https://example.com "title")');
      expect(saved).toContain("New content");
    },
  );

  it("does not restore metadata from a deleted block", () => {
    const source = "Before ![alt](./test.png) after\n\nKeep\n";
    expect(
      preserveMarkdownSource(source, "Before  after\n\nKeep\n", "Keep\n"),
    ).toBe("Keep\n");
  });
});
