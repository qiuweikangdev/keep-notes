import { describe, expect, it, vi } from "vitest";
import { characterDiff } from "diff";

import {
  ensureEditableBlocks,
  markdownEquals,
  parseMarkdown,
  preserveMarkdownSource,
  repairMarkdownSourceBeforeParse,
  resolveEditorImageUrl,
  serializeMarkdown,
} from "./markdown";

describe("Markdown source preservation", () => {
  type TestBlock = {
    content?: string;
    children?: TestBlock[];
    type: string;
  };

  it("serializes large block arrays in cooperative batches", async () => {
    const blocks = Array.from({ length: 160 }, (_, index) => ({
      content: index === 23 || index === 24 ? "" : `Paragraph ${index + 1}`,
      type: "paragraph",
    }));
    const serialize = vi.fn(
      (batch: TestBlock[]) =>
        `${batch.map((block) => block.content).join("\n\n")}\n`,
    );

    await expect(
      serializeMarkdown<TestBlock>(
        { blocksToMarkdownLossy: serialize },
        blocks,
      ),
    ).resolves.toBe(`${blocks.map((block) => block.content).join("\n\n")}\n`);
    expect(serialize.mock.calls.length).toBeGreaterThan(1);
  });

  it("serializes multiline markup with source line breaks", async () => {
    const exported = `<GoogleAdsenseBanner\\
  :ad-slot="adSlot"\\
  ad-format="horizontal"\\
/>`;

    await expect(
      serializeMarkdown<TestBlock>({ blocksToMarkdownLossy: () => exported }, [
        { type: "paragraph" },
      ]),
    ).resolves.toBe(exported.replaceAll("\\\n", "\n"));
  });

  it("serializes multiline CSS source without hard-break escapes", async () => {
    const exported = `:deep(.home-adsense-banner--pc) {\\
  padding: 24px 0px;\\
}`;

    await expect(
      serializeMarkdown<TestBlock>({ blocksToMarkdownLossy: () => exported }, [
        { type: "paragraph" },
      ]),
    ).resolves.toBe(exported.replaceAll("\\\n", "\n"));
  });

  it("removes the spacer line emitted after markup hard breaks", async () => {
    const exported = `<GoogleAdsenseBanner

  :ad-slot="adSlot"

  ad-format="horizontal"

/>`;

    await expect(
      serializeMarkdown<TestBlock>({ blocksToMarkdownLossy: () => exported }, [
        { type: "paragraph" },
      ]),
    ).resolves.toBe(`<GoogleAdsenseBanner
  :ad-slot="adSlot"
  ad-format="horizontal"
/>`);
  });

  it("preserves user-authored blank lines inside markup", async () => {
    const exported = `<section>


  <p>First</p>

  <p>Second</p>

</section>`;

    await expect(
      serializeMarkdown<TestBlock>({ blocksToMarkdownLossy: () => exported }, [
        { type: "paragraph" },
      ]),
    ).resolves.toBe(`<section>

  <p>First</p>
  <p>Second</p>
</section>`);
  });

  it("keeps non-markup hard breaks and fenced code unchanged", async () => {
    const ordinaryText = "First\\\nSecond";
    const fencedCode = "```html\n<Component\\\n/>\n```";

    await expect(
      serializeMarkdown<TestBlock>(
        { blocksToMarkdownLossy: () => ordinaryText },
        [{ type: "paragraph" }],
      ),
    ).resolves.toBe(ordinaryText);
    await expect(
      serializeMarkdown<TestBlock>(
        { blocksToMarkdownLossy: () => fencedCode },
        [{ type: "codeBlock" }],
      ),
    ).resolves.toBe(fencedCode);
  });

  it("removes only serializer-added trailing backslashes from code blocks", async () => {
    const content = [
      '<BookOpenText aria-hidden="true" />',
      '<h1 className="title">Title</h1>',
      "<p>",
      "  Content",
      "</p>",
    ].join("\n");
    const exported = [
      "```javascript",
      '<BookOpenText aria-hidden="true" />\\',
      '<h1 className="title">Title</h1>\\',
      "<p>\\",
      "  Content\\",
      "</p>",
      "```",
      "",
    ].join("\n");

    await expect(
      serializeMarkdown<TestBlock>({ blocksToMarkdownLossy: () => exported }, [
        { type: "codeBlock", content },
      ]),
    ).resolves.toBe(["```javascript", content, "```", ""].join("\n"));
  });

  it("preserves trailing backslashes that belong to code block content", async () => {
    const content = ["const first = one \\", "  + two \\", "  + three;"].join(
      "\n",
    );
    const exported = ["```javascript", content, "```", ""].join("\n");

    await expect(
      serializeMarkdown<TestBlock>({ blocksToMarkdownLossy: () => exported }, [
        { type: "codeBlock", content },
      ]),
    ).resolves.toBe(exported);
  });

  it("escapes markup only in prose before parsing", async () => {
    let received = "";
    const source = [
      "# Intro",
      "",
      '<section class="card">',
      "  <h2>Title</h2>",
      "</section>",
      "",
      "`<InlineTag />`",
      "",
      "<https://example.com>",
      "",
      "```tsx",
      "<CodeTag />",
      "```",
    ].join("\n");

    await parseMarkdown<TestBlock>(
      {
        tryParseMarkdownToBlocks: (markdown) => {
          received = markdown;
          return [];
        },
      },
      source,
    );

    expect(received).not.toContain('<section class="card">');
    expect(received).not.toContain("<h2>Title</h2>");
    expect(received).toContain("`<InlineTag />`");
    expect(received).toContain("<https://example.com>");
    expect(received).toContain("```tsx\n<CodeTag />\n```");
  });

  it("restores bare URL links without absorbing punctuation or inline code", async () => {
    const url =
      "https://x1n6w1z0bhz.feishu.cn/wiki/IqG8wokD2i2WuckNjhZcfR9pnHh";
    const existingLink = {
      type: "link",
      href: "https://example.com",
      content: [{ type: "text", text: "existing", styles: {} }],
    };
    const blocks = await parseMarkdown<Record<string, unknown>>(
      {
        tryParseMarkdownToBlocks: () => [
          {
            type: "bulletListItem",
            content: [
              {
                type: "text",
                text: `文档：${url}。`,
                styles: {},
              },
              {
                type: "text",
                text: url,
                styles: { code: true },
              },
              existingLink,
            ],
          },
        ],
      },
      `* ${url}`,
    );

    expect(blocks[0].content).toEqual([
      { type: "text", text: "文档：", styles: {} },
      {
        type: "link",
        href: url,
        content: [{ type: "text", text: url, styles: {} }],
      },
      { type: "text", text: "。", styles: {} },
      { type: "text", text: url, styles: { code: true } },
      existingLink,
    ]);
  });

  it("nests quoted markdown list items under their quote after parsing", async () => {
    let received = "";
    const blocks = await parseMarkdown<TestBlock>(
      {
        tryParseMarkdownToBlocks: (markdown) => {
          received = markdown;
          return [
            { type: "quote", content: "Quote text" },
            { type: "bulletListItem", content: "First item" },
            { type: "bulletListItem", content: "Second item" },
          ];
        },
      },
      "> Quote text\n>\n> - First item\n> - Second item\n",
    );

    expect(received).toBe("> Quote text\n\n- First item\n- Second item\n");
    expect(blocks).toEqual([
      {
        type: "quote",
        content: "Quote text",
        children: [
          { type: "bulletListItem", content: "First item" },
          { type: "bulletListItem", content: "Second item" },
        ],
      },
    ]);
  });

  it("restores nested quoted list levels under one empty parent quote", async () => {
    let received = "";
    const blocks = await parseMarkdown<TestBlock>(
      {
        tryParseMarkdownToBlocks: (markdown) => {
          received = markdown;
          return [
            { type: "quote", content: "" },
            { type: "bulletListItem", content: "1" },
            {
              type: "bulletListItem",
              content: "2",
              children: [{ type: "bulletListItem", content: "2" }],
            },
          ];
        },
      },
      "> - 1\n> - 2\n>   - 2\n",
    );

    expect(received).toBe(">\n\n- 1\n- 2\n  - 2\n");
    expect(blocks).toEqual([
      {
        type: "quote",
        content: "",
        children: [
          { type: "bulletListItem", content: "1" },
          {
            type: "bulletListItem",
            content: "2",
            children: [{ type: "bulletListItem", content: "2" }],
          },
        ],
      },
    ]);
  });

  it("serializes quote-owned bullet items as nested quote markdown", async () => {
    const serialize = vi.fn((blocks: TestBlock[]) =>
      blocks[0]?.type === "quote"
        ? "> Quote text\n"
        : "* First item\n* Second item\n",
    );

    await expect(
      serializeMarkdown<TestBlock>({ blocksToMarkdownLossy: serialize }, [
        {
          type: "quote",
          content: "Quote text",
          children: [
            { type: "bulletListItem", content: "First item" },
            { type: "bulletListItem", content: "Second item" },
          ],
        },
      ]),
    ).resolves.toBe("> Quote text\n>\n> - First item\n> - Second item\n");
    expect(serialize).toHaveBeenCalledWith([
      { type: "quote", content: "Quote text", children: [] },
    ]);
  });

  it("omits the empty quote placeholder before a nested child list", async () => {
    const serialize = vi.fn((blocks: TestBlock[]) =>
      blocks[0]?.type === "quote" ? ">\n" : "* 1\n* 2\n  * 2\n",
    );

    await expect(
      serializeMarkdown<TestBlock>({ blocksToMarkdownLossy: serialize }, [
        {
          type: "quote",
          content: "",
          children: [
            { type: "bulletListItem", content: "1" },
            {
              type: "bulletListItem",
              content: "2",
              children: [{ type: "bulletListItem", content: "2" }],
            },
          ],
        },
      ]),
    ).resolves.toBe("> - 1\n> - 2\n>   - 2\n");
  });

  it("restores missing quote prefixes around a preserved child list", () => {
    const source = ">\n\n* 1\n* 2\n  * 2\n";
    const serialized = "> - 1\n> - 2\n>   - 2\n";

    expect(preserveMarkdownSource(source, serialized, serialized)).toBe(
      serialized,
    );
  });

  it("does not pull a serialized outer list into an empty quote", () => {
    const source = ">\n\n* outside\n";
    const serialized = ">\n\n- outside\n";

    expect(preserveMarkdownSource(source, serialized, serialized)).toBe(source);
  });

  it("normalizes only the parser input while retaining source whitespace", async () => {
    const source = "\uFEFF# Title  \r\n\r\n* item\t \r\n\r\n";
    let received = "";

    await parseMarkdown(
      {
        tryParseMarkdownToBlocks: (markdown) => {
          received = markdown;
          return [];
        },
      },
      source,
    );

    expect(received).toBe("# Title  \n\n* item\t \n\n");
    expect(source).toBe("\uFEFF# Title  \r\n\r\n* item\t \r\n\r\n");
  });

  it("keeps parsed image block URLs for the editor rendering resolver", async () => {
    await expect(
      parseMarkdown(
        {
          tryParseMarkdownToBlocks: () => [
            {
              type: "image",
              props: {
                url: "images/demo.webp",
              },
            },
          ],
        },
        "![img](images/demo.webp)",
      ),
    ).resolves.toEqual([
      {
        type: "image",
        props: {
          url: "images/demo.webp",
        },
      },
    ]);
  });

  it("promotes markdown image syntax paragraphs to image blocks", async () => {
    const sourceUrl =
      "https://file-cdn.example.com/image.jpg?image_process=resize,w_702/quality,Q_70/format,webp/w_1920/sharpen,60";

    await expect(
      parseMarkdown(
        {
          tryParseMarkdownToBlocks: () => [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "!",
                  styles: {},
                },
                {
                  type: "link",
                  href: sourceUrl,
                  content: [
                    {
                      type: "text",
                      text: "image-20260702141804557",
                      styles: {},
                    },
                  ],
                },
              ],
            },
          ],
        },
        `![image-20260702141804557](${sourceUrl})`,
      ),
    ).resolves.toEqual([
      {
        type: "image",
        props: {
          name: "image-20260702141804557",
          url: sourceUrl,
        },
      },
    ]);
  });

  it("keeps plain markdown image fallbacks eligible for image promotion", async () => {
    const sourceUrl = "https://example.com/image.png";

    await expect(
      parseMarkdown(
        {
          tryParseMarkdownToBlocks: () => [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: `![image](${sourceUrl})`,
                  styles: {},
                },
              ],
            },
          ],
        },
        `![image](${sourceUrl})`,
      ),
    ).resolves.toEqual([
      {
        type: "image",
        props: {
          name: "image",
          url: sourceUrl,
        },
      },
    ]);
  });

  it("returns the serializer output without rewriting whitespace", async () => {
    const serialized = "# Title  \r\n\r\n* item\t \r\n";

    await expect(
      serializeMarkdown(
        {
          blocksToMarkdownLossy: () => serialized,
        },
        [],
      ),
    ).resolves.toBe(serialized);
  });
});

describe("markdownEquals", () => {
  it("does not hide source formatting differences", () => {
    expect(markdownEquals("* item\r\n", "- item\n")).toBe(false);
    expect(markdownEquals("# Title  \n", "# Title\n")).toBe(false);
    expect(markdownEquals("# Title\n", "# Title\n")).toBe(true);
  });
});

describe("repairMarkdownSourceBeforeParse", () => {
  it("preserves long runs of Windows line endings inside the file", () => {
    const input = "A" + "\r\n".repeat(2000) + "B";
    expect(repairMarkdownSourceBeforeParse(input)).toBe(input);
    expect(repairMarkdownSourceBeforeParse(input + "  \r\n\t\r\n \r\n")).toBe(
      input + "  \r\n\r\n",
    );
    expect(repairMarkdownSourceBeforeParse("A\r\n \r\n")).toBe("A\r\n \r\n");
  });

  it("collapses an excessive trailing blank-line run before parsing", () => {
    const source = `| A | B |\r\n| --- | --- |\r\n| 1 | 2 |${"\r\n".repeat(2_000)}`;

    expect(repairMarkdownSourceBeforeParse(source)).toBe(
      "| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\r\n\r\n",
    );
  });

  it("keeps trailing blank lines that belong to an unclosed code fence", () => {
    const source = `\`\`\`text\nvalue${"\n".repeat(8)}`;

    expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
  });

  it("preserves a terminal empty nested list item", () => {
    const source = [
      "* 列表1",
      "* 列表2",
      "* 列表3",
      "  * 列表3-1",
      "    * 列表3-1-1",
      "    *",
      "",
    ].join("\n");

    expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
  });

  it("keeps a standalone literal star outside a list", () => {
    expect(repairMarkdownSourceBeforeParse("正文\n\n*\n")).toBe("正文\n\n*\n");
  });

  it("does not treat standalone indented code as a nested list", () => {
    const source = ["正文", "", "    * code * more", ""].join("\n");

    expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
  });

  it("does not reinterpret a fence info string as code content", () => {
    const source = [
      "核心步骤",
      "",
      "```bash写一个 while True 无限循环",
      "不断从数据库查任务",
      "```",
      "",
    ].join("\n");

    expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
  });

  it("preserves language aliases and fence metadata", () => {
    expect(
      repairMarkdownSourceBeforeParse(
        "~~~sh echo ready\r\necho next\r\n~~~\r\n",
      ),
    ).toBe("~~~sh echo ready\r\necho next\r\n~~~\r\n");
  });

  it("leaves valid and unsupported fenced-code openings unchanged", () => {
    const source = [
      "```bash",
      "echo ready",
      "```",
      "",
      "```unknownlang joined content",
      "value",
      "```",
      "",
    ].join("\n");

    expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
  });

  it("does not split a supported one-character prefix from a custom language", () => {
    const source = "```customlang joined content\nvalue\n```\n";

    expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
  });

  it("does not guess how to split an existing ASCII fence info string", () => {
    const source = [
      "```texthtml.h5-layout {",
      "  color: red;",
      "}",
      "```",
      "",
    ].join("\n");

    expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
  });

  it("does not repair fence-like text inside an open code block", () => {
    const source = ["````text", "```bash写一个循环", "````", ""].join("\n");

    expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
  });

  it.each(["```not-a-close", "````not-a-close"])(
    "does not treat a fence with trailing text as a closing fence: %s",
    (fenceLikeContent) => {
      const source = [
        "```text",
        fenceLikeContent,
        "```bash写一个循环",
        "```",
        "",
      ].join("\n");

      expect(repairMarkdownSourceBeforeParse(source)).toBe(source);
    },
  );
});

describe("preserveMarkdownSource", () => {
  it("bounds source preservation for bulk replacements below the document size limit", () => {
    const source = `old:${"a".repeat(4_000)}\r\n`;
    const baseline = source.replace("\r\n", "\n");
    const edited = `new:${"b".repeat(4_000)}\n`;
    const diff = vi.spyOn(characterDiff, "diff");

    try {
      const started = performance.now();
      const saved = preserveMarkdownSource(source, baseline, edited);
      if (process.env.EDITOR_PERF_REPORT === "1") {
        console.info("[editor-source-preservation-benchmark]", {
          characters: edited.length,
          durationMs: performance.now() - started,
        });
      }
      expect(saved).toBe(edited.replace(/\n$/u, "\r\n"));
      expect(diff).toHaveBeenCalled();
      for (const [, , options] of diff.mock.calls) {
        expect(options).toEqual(
          expect.objectContaining({
            maxEditLength: expect.any(Number),
            timeout: expect.any(Number),
          }),
        );
      }
    } finally {
      diff.mockRestore();
    }
  });

  it("keeps the complete edited content when source diffing times out", () => {
    const source = "Old text\r\n";
    const baseline = "Old text\n";
    const edited = "New **content**\n\nAnother paragraph\n";
    const diff = vi.spyOn(characterDiff, "diff");
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValueOnce(0)
      .mockReturnValue(1000);

    try {
      expect(preserveMarkdownSource(source, baseline, edited)).toBe(
        edited.replace(/\n$/u, "\r\n"),
      );
      expect(
        diff.mock.results.some((result) => result.value === undefined),
      ).toBe(true);
    } finally {
      diff.mockRestore();
      clock.mockRestore();
    }
  });

  it("does not carry an excessive table tail into a structural edit", () => {
    const source = `| A | B |\n| --- | --- |\n| 1 | 2 |${"\n".repeat(2_000)}`;
    const baseline = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    const edited = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n";

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\n",
    );
  });

  it("does not carry an excessive list tail into a structural edit", () => {
    const source = `* alpha\n* beta${"\n".repeat(2_000)}`;
    const baseline = "- alpha\n- beta\n";
    const edited = "- alpha\n- beta\n- gamma\n";

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      "* alpha\n* beta\n* gamma\n\n",
    );
  });

  it("does not restore serializer-added blank lines after a rich-text edit", () => {
    const source = "First\n\nSecond\n\nThird\n";
    const baseline = "First\nSecond\nThird\n";
    const edited = "First\nSecond updated\nThird\n";

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(edited);
    const editedWithInsertedParagraph =
      "First\nInserted\nSecond updated\nThird\n";
    expect(
      preserveMarkdownSource(source, baseline, editedWithInsertedParagraph),
    ).toBe(editedWithInsertedParagraph);
  });

  it("removes serializer-added blank lines between nested list items", () => {
    const source = [
      "# 测试",
      "",
      "* 列表1",
      "",
      "  * 列表2",
      "",
      "  * test222332232223222 `行32内代码`",
      "",
      "  * `2行内代码`",
      "",
    ].join("\n");
    const baseline = [
      "# 测试",
      "",
      "* 列表1",
      "  * 列表2",
      "  * test222332232223222 `行32内代码`",
      "  * `2行内代码`",
      "",
    ].join("\n");
    const edited = baseline.replace("列表2", "列表2更新");

    const result = preserveMarkdownSource(source, baseline, edited);
    expect(result).toBe(
      [
        "# 测试",
        "",
        "* 列表1",
        "  * 列表2更新",
        "  * test222332232223222 `行32内代码`",
        "  * `2行内代码`",
        "",
      ].join("\n"),
    );
  });

  it("reconciles legacy block gaps even without a rich-text edit", () => {
    const source = ["# 测试", "", "", "", "* 列表1", "  * 列表2", ""].join(
      "\n",
    );
    const baseline = "# 测试\n\n- 列表1\n  - 列表2\n";

    expect(preserveMarkdownSource(source, baseline, baseline)).toBe(
      "# 测试\n\n* 列表1\n  * 列表2\n",
    );
  });

  it("reconciles the exact nested-list source shape from the editor", () => {
    const source =
      "# 测试\n\n\n\n* 列表1\n  * 列表2\n  * test22233223222322222`行32内代码` \n  * `2行内代码`\n";
    const baseline =
      "# 测试\n\n* 列表1\n  * 列表2\n  * test22233223222322222`行32内代码`\n  * `2行内代码`\n";

    expect(preserveMarkdownSource(source, baseline, baseline)).toBe(
      "# 测试\n\n* 列表1\n  * 列表2\n  * test22233223222322222`行32内代码` \n  * `2行内代码`\n",
    );
  });

  it("preserves source markers across every nested list depth", () => {
    const source = [
      "- 父列表",
      "  - 子列表",
      "    - 孙列表",
      "      - 第四层",
      "",
    ].join("\n");
    const baseline = [
      "* 父列表",
      "",
      "  * 子列表",
      "",
      "    * 孙列表",
      "",
      "      * 第四层",
      "",
    ].join("\n");
    const edited = baseline.replace("第四层", "第四层更新");

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      source.replace("第四层", "第四层更新"),
    );
  });

  it("repairs partially joined nested list items from the rich-text baseline", () => {
    const source = [
      "## API",
      "* `invoke()`",
      "  * sync",
      "  * `ainvoke()`  * async",
      "* `stream()`  * stream child",
    ].join("\n");
    const baseline = [
      "## API",
      "",
      "* `invoke()`",
      "",
      "  * sync",
      "",
      "* `ainvoke()`",
      "",
      "  * async",
      "",
      "* `stream()`",
      "",
      "  * stream child",
    ].join("\n");

    expect(preserveMarkdownSource(source, baseline, baseline)).toBe(
      [
        "## API",
        "* `invoke()`",
        "  * sync",
        "* `ainvoke()`",
        "  * async",
        "* `stream()`",
        "  * stream child",
      ].join("\n"),
    );
  });

  it("keeps new nested list items on separate lines with editor indentation", () => {
    const source = [
      "* `invoke()`",
      "  * sync",
      "* `stream()`",
      "  * stream child",
    ].join("\n");
    const baseline = [
      "* `invoke()`",
      "",
      "  * sync",
      "",
      "* `stream()`",
      "",
      "  * stream child",
    ].join("\n");
    const edited = [
      "* `invoke()`",
      "",
      "  * sync",
      "",
      "* `ainvoke()`",
      "",
      "  * async",
      "",
      "* `stream()`",
      "",
      "  * stream child",
    ].join("\n");

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      [
        "* `invoke()`",
        "  * sync",
        "* `ainvoke()`",
        "  * async",
        "* `stream()`",
        "  * stream child",
      ].join("\n"),
    );
  });

  it.each(["", "\n", "\r\n"])(
    "uses multiline markup serialization directly for a blank source",
    (source) => {
      const serialized = `<GoogleAdsenseBanner
  :ad-slot="googleAdsenseConfig.comment.mb.slot"
  ad-format="horizontal"
/>
`;

      expect(preserveMarkdownSource(source, "\n", serialized)).toBe(
        serialized.trimEnd(),
      );
    },
  );

  it("transfers a small rich-text edit without adopting serializer spacing", () => {
    const source = [
      "# AI SDK Core",
      "",
      "- 文本生成",
      "- 结构化数据生成",
      "- 工具调用",
      "",
    ].join("\n");
    const baseline = [
      "# AI SDK Core",
      "",
      "- 文本生成",
      "",
      "- 结构化数据生成",
      "",
      "- 工具调用",
      "",
    ].join("\n");
    const edited = baseline.replace("文本生成", "文本生成1");

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      source.replace("文本生成", "文本生成1"),
    );
  });

  it("preserves line endings, list markers, and trailing spaces", () => {
    const source = "# Title  \r\n\r\n* alpha  \r\n* beta\r\n";
    const baseline = "# Title\n\n- alpha\n\n- beta\n";
    const edited = "# Title\n\n- alpha1\n\n- beta\n";

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      "# Title  \r\n\r\n* alpha1  \r\n* beta\r\n",
    );
  });

  it("returns the exact source when the rich document did not change", () => {
    const source = "* item\r\n";
    const baseline = "- item\n";

    expect(preserveMarkdownSource(source, baseline, baseline)).toBe(source);
  });

  it("keeps line breaks when rich text replaces the whole source document", () => {
    expect(
      preserveMarkdownSource("# Initial", "# Initial\n", "测试1\n测试2\n"),
    ).toBe("测试1\n测试2");
  });

  it("maps an edit to the correct repeated line", () => {
    const source = "- item\n- item\n";
    const baseline = "- item\n\n- item\n";
    const edited = "- item\n\n- item2\n";

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      "- item\n- item2\n",
    );
  });

  it("preserves formatting across consecutive rich-text edits", () => {
    const source = "* alpha\r\n* beta\r\n";
    const baseline = "- alpha\n\n- beta\n";
    const firstEdited = "- alpha1\n\n- beta\n";
    const firstSource = preserveMarkdownSource(source, baseline, firstEdited);
    const secondEdited = "- alpha1\n\n- beta2\n";

    expect(preserveMarkdownSource(firstSource, firstEdited, secondEdited)).toBe(
      "* alpha1\r\n* beta2\r\n",
    );
  });

  it("removes a rich-text block without rewriting neighboring spacing", () => {
    const source = "- alpha\n- beta\n";
    const baseline = "- alpha\n\n- beta\n";
    const edited = "- alpha\n";

    expect(preserveMarkdownSource(source, baseline, edited)).toBe("- alpha\n");
  });

  it("preserves fenced code language and content when editing surrounding text", () => {
    const source = [
      "Before",
      "",
      "```ts",
      "const value = 1;",
      "```",
      "",
      "After",
      "",
    ].join("\n");
    const baseline = source;
    const edited = source.replace("Before", "Before edit");

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      source.replace("Before", "Before edit"),
    );
  });

  it.each([
    { ending: "\n", fence: "```", name: "backtick fences with LF" },
    { ending: "\r\n", fence: "~~~", name: "tilde fences with CRLF" },
  ])(
    "keeps the language and first code line separate for $name",
    ({ ending, fence }) => {
      const serialized = [
        `${fence}text`,
        "html.h5-layout {",
        "  color: red;",
        "}",
        fence,
        "",
      ].join(ending);

      expect(preserveMarkdownSource("", ending, serialized)).toBe(
        serialized.slice(0, -ending.length),
      );
    },
  );

  it("keeps the fence boundary separate across later code edits", () => {
    const source = [
      "```text",
      "html.h5-layout {",
      "  color: red;",
      "}",
      "```",
    ].join("\n");
    const baseline = `${source}\n`;
    const edited = baseline.replace("color: red", "color: blue");

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      source.replace("color: red", "color: blue"),
    );
  });

  it("skips character-level source preservation for large documents", () => {
    const text = "a".repeat(9_000);
    const source = `* ${text}\r\n`;
    const baseline = `- ${text}\n`;
    const edited = `- ${text}b\n`;

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      `* ${text}b\r\n`,
    );
  });

  it("preserves dash list markers in large documents when the serializer emits stars", () => {
    const exportedJson = "a".repeat(9_000);
    const source = [
      "## 账户1 【已废】",
      "",
      "- 2026/6/18 : <qqqiuwk@gmail.com>",
      "- cockpit-tools",
      "- 目前 已废",
      "",
      "```json",
      exportedJson,
      "```",
      "",
    ].join("\n");
    const baseline = source.replaceAll("- ", "* ");
    const edited = baseline.replace("cockpit-tools", "cockpit-tools1");

    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      source.replace("cockpit-tools", "cockpit-tools1"),
    );
  });

  it("keeps untouched quote and table source stable during a rich-text edit", () => {
    const source = [
      "# Editor audit sandbox",
      "",
      "- first item",
      "- second item",
      "  - nested item",
      "",
      "1. ordered one",
      "2. ordered two",
      "",
      "> Quote line one",
      "> Quote line two",
      "",
      "| Name | Value |",
      "| --- | --- |",
      "| Alpha | 1 |",
      "| Beta | 2 |",
      "",
      "After",
    ].join("\n");
    const edited = [
      "# Editor audit sandbox",
      "",
      "- first item",
      "- second item",
      "  - nested item",
      "",
      "1. ordered onennSave marker",
      "2. ordered two",
      "",
      "> Quote line one\\",
      ">  Quote line two",
      "",
      "| Name       | Value      |",
      "| ---------- | ---------- |",
      "| Alpha      | 1          |",
      "| Beta       | 2          |",
      "",
      "After",
    ].join("\n");

    expect(preserveMarkdownSource(source, source, edited)).toBe(
      source.replace("ordered one", "ordered onennSave marker"),
    );
  });

  it("keeps table separators and cell spacing when a cell changes", () => {
    const source = [
      "| Name | Value |",
      "| --- | --- |",
      "| Alpha | 1 |",
      "| Beta | 2 |",
    ].join("\n");
    const edited = [
      "| Name       | Value      |",
      "| ---------- | ---------- |",
      "| Alpha      | 10         |",
      "| Beta       | 2          |",
    ].join("\n");

    expect(preserveMarkdownSource(source, source, edited)).toBe(
      source.replace("| Alpha | 1 |", "| Alpha | 10 |"),
    );
  });

  it.each(["", " ", "  ", "   ", " \t  "])(
    "does not duplicate whitespace in empty table cells (%j)",
    (spacing) => {
      const source = [
        `| Name |${spacing}|`,
        "| --- | --- |",
        `| Alpha |${spacing}|`,
      ].join("\n");
      const baseline = [
        "| Name       |            |",
        "| ---------- | ---------- |",
        "| Alpha      |            |",
      ].join("\n");
      const edited = baseline.replace("Alpha", "Beta ");

      expect(preserveMarkdownSource(source, baseline, edited)).toBe(
        source.replace("Alpha", "Beta"),
      );
    },
  );

  it("keeps empty table cell padding bounded across repeated edits", () => {
    const initialSource = [
      "| at | in | on |",
      "| --- | --- | --- |",
      "|  |  |  |",
      "",
    ].join("\n");
    let source = initialSource;
    let baseline = initialSource;

    for (let index = 0; index < 12; index += 1) {
      const edited = initialSource.replace("at", `at${index}`);
      source = preserveMarkdownSource(source, baseline, edited);
      baseline = edited;

      expect(source).toBe(edited);
    }
  });

  it("keeps padding stable when a table cell is filled, cleared, and filled again", () => {
    const emptySource = "| Name | Value |\n| --- | --- |\n| Alpha |  |\n";
    const filled = emptySource.replace("| Alpha |  |", "| Alpha | 点 |");
    const firstFilled = preserveMarkdownSource(
      emptySource,
      emptySource,
      filled,
    );
    expect(firstFilled).toBe(
      emptySource.replace("| Alpha |  |", "| Alpha | 点 |"),
    );

    const cleared = preserveMarkdownSource(firstFilled, filled, emptySource);
    expect(cleared).toBe(emptySource);
    expect(preserveMarkdownSource(cleared, emptySource, filled)).toBe(
      firstFilled,
    );
  });

  it("keeps GFM table alignment markers when a cell changes", () => {
    const source = [
      "| Name | Value | Notes |",
      "| :--- | ---: | :---: |",
      "| Alpha | 1 | Keep |",
    ].join("\n");
    const edited = [
      "| Name | Value | Notes |",
      "| :--- | ---: | :---: |",
      "| Alpha | 10 | Updated |",
    ].join("\n");

    expect(preserveMarkdownSource(source, source, edited)).toBe(edited);
  });
});

describe("ensureEditableBlocks", () => {
  it("creates one editable block for an empty document", () => {
    expect(ensureEditableBlocks([], () => "paragraph")).toEqual(["paragraph"]);
  });

  it("preserves parsed blocks when content exists", () => {
    expect(ensureEditableBlocks(["heading"], () => "paragraph")).toEqual([
      "heading",
    ]);
  });
});

describe("resolveEditorImageUrl", () => {
  it("keeps absolute and data URLs unchanged", () => {
    expect(
      resolveEditorImageUrl("https://example.com/a.png", "/notes/a.md"),
    ).toBe("https://example.com/a.png");
    expect(
      resolveEditorImageUrl("data:image/png;base64,abc", "/notes/a.md"),
    ).toBe("data:image/png;base64,abc");
  });

  it("resolves relative image URLs against the markdown file directory", () => {
    expect(
      resolveEditorImageUrl("images/demo image.png", "/Users/me/notes/a.md"),
    ).toBe("file:///Users/me/notes/images/demo%20image.png");
  });

  it("converts absolute local paths to file URLs", () => {
    expect(
      resolveEditorImageUrl("/Users/me/Pictures/a.png", "/notes/a.md"),
    ).toBe("file:///Users/me/Pictures/a.png");
  });

  it("leaves relative URLs unchanged when the markdown file path is unknown", () => {
    expect(resolveEditorImageUrl("images/a.png", null)).toBe("images/a.png");
  });
});
