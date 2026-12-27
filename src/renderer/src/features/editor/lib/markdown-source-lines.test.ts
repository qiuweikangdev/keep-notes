import { BlockNoteEditor } from "@blocknote/core";
import { describe, expect, it } from "vitest";

import { editorSchema } from "./blocknote-schema";
import {
  parseMarkdown,
  preserveMarkdownSource,
  repairMarkdownSourceBeforeParse,
  serializeMarkdown,
} from "./markdown";
import {
  splitMarkdownHeader,
  splitMarkdownTableRow,
} from "./markdown-source-lines";

describe("lossless local Markdown edits", () => {
  it.each([
    "\uFEFF---\r\ntitle: 方案\r\nsummary: |\r\n  a\r\n  b\r\n---\r\n",
    "---\n---\n",
    "---\ntags: [a, b]\n...\n",
  ])(
    "preserves the raw header while changing body structure (%s)",
    async (header) => {
      const source = header + "\n# 标题\n";
      const editor = BlockNoteEditor.create({ schema: editorSchema });
      const initial = await parseMarkdown(editor, source);
      expect(initial.map((b) => b.type)).toEqual(["heading"]);
      const baseline = await serializeMarkdown(editor, initial);
      const saved = preserveMarkdownSource(
        source,
        baseline,
        "# 标题\n\n新段落\n",
      );
      expect(saved.startsWith(header)).toBe(true);
      const fresh = await parseMarkdown(editor, saved);
      expect(fresh.map((b) => b.type)).toEqual(["heading", "paragraph"]);
    },
  );

  it("does not hide incomplete metadata, ordinary thematic breaks or quoted dividers", () => {
    const incomplete = "---\ntitle: Keep\n\n# Body\n";
    expect(splitMarkdownHeader(incomplete)).toMatchObject({
      header: "",
      unclosed: true,
      body: incomplete,
    });
    for (const text of [
      "---\n\n正文\n\n---\n",
      "正文\n\n---\ntitle: 测试\n---\n",
      "> ---\n> key: value\n> ---\n",
    ])
      expect(splitMarkdownHeader(text).body).toBe(text);
  });

  it.each([
    "\uFEFF# 原题\r\n\n- [X] 甲  \n  + 子\r\n    * 尾\r\n\r\n\r\n\r\n",
    "# 原题\n\n- 首行\n\n  第二段\n\n- 下一项\n",
    "# 原题\n\n| A | B |\n| :--- | ---: |\n| 甲 | \\*示例\\* |\n| 乙 | ![样例](./a.png) |\n",
    '# 原题\n\n[文档][ref]\n\n[ref]: ./note.md "标题"\n\n<!-- 保留 -->\n',
    "# 原题\n\n- 同一项\n\n- 下一项\n\n" + "普通正文。\n\n".repeat(1500),
  ])("does not rewrite an untouched region (%#)", async (source) => {
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    const blocks = await parseMarkdown(editor, source);
    const baseline = await serializeMarkdown(editor, blocks);
    const saved = preserveMarkdownSource(
      source,
      baseline,
      baseline.replace("原题", "新标题"),
    );
    expect(saved).toBe(source.replace("原题", "新标题"));
  });

  it("writes two independent local edits and keeps the intervening table intact", () => {
    const table = "| A | B |\r\n| :--- | ---: |\r\n| x | ![a](b) |";
    const source = "开头\r\n\r\n" + table + "\r\n\r\n结尾\r\n";
    const base = "开头\n\n| A | B |\n| --- | ---: |\n| x |  |\n\n结尾\n";
    expect(
      preserveMarkdownSource(
        source,
        base,
        base.replace("开头", "第一段").replace("结尾", "最后一段"),
      ),
    ).toBe(source.replace("开头", "第一段").replace("结尾", "最后一段"));
  });

  it("distinguishes a real column alignment edit from serializer padding", () => {
    const source = "| a | b |\n| :--- | ---: |\n| 甲 | 乙 |\n";
    const baseline = source.replace(":---", "----------");
    const saved = preserveMarkdownSource(
      source,
      baseline,
      baseline.replace("----------", ":--------:"),
    );
    expect(saved).toMatch(/\| :-+: \| ---: \|/u);
  });

  it("keeps mixed table edges, escaped pipes and an ordinary following paragraph", async () => {
    const table = "| A | B |\n| --- | --- |\nX | Y\n| M | N |\nA\\|B | C\\|\n";
    const input = table + "普通段落\n";
    expect(repairMarkdownSourceBeforeParse(input)).toBe(table + "\n普通段落\n");
    expect(splitMarkdownTableRow("A\\|B | C\\|")?.cells).toEqual([
      "A\\|B ",
      " C\\|",
    ]);
    const editor = BlockNoteEditor.create({ schema: editorSchema });
    const blocks = await parseMarkdown(editor, input);
    expect(blocks.map((b) => b.type)).toEqual(["table", "paragraph"]);
    expect(blocks[0].content).toMatchObject({
      rows: [
        {},
        { cells: [{ content: [{ text: "X" }] }, { content: [{ text: "Y" }] }] },
        {},
        {
          cells: [
            { content: [{ text: "A|B" }] },
            { content: [{ text: "C|" }] },
          ],
        },
      ],
    });
    const baseline = await serializeMarkdown(editor, blocks);
    expect(
      preserveMarkdownSource(input, baseline, baseline.replace("X", "改")),
    ).toBe(input.replace("X", "改"));
  });

  it("does not treat code whitespace changes as table padding", () => {
    const source = "```text\n| 标题 | 列 |\n```\n\n原文\n";
    const edited = source.replace(" 标题 ", "  标题  ").replace("原文", "修订");
    expect(preserveMarkdownSource(source, source, edited)).toBe(edited);
  });
});
