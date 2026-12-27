import { needsRichMarkdownHTML } from "./markdown-rich-blocks";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

function escapeText(text: string, atStart: boolean, inLink: boolean) {
  // 输入规则已经转换的格式在模型里有独立标记。这里只编码会被下一次 Markdown 解析消费的字面文本。
  let result = text
    .replace(/&(?=#(?:32|33|38|58|60);)/gu, "&#38;")
    .replace(
      /\\(?=[\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e])/gu,
      "\\\\",
    )
    .replace(/`/gu, "\\`")
    .replace(/<(?=br\s*\/?>)/giu, "&#60;")
    .replace(/!(?=\[)/gu, "&#33;")
    .replace(/\[(?=[^[\]\r\n]*\](?:\(|\[))/gu, "\\[");
  // 用户录入的纯文本 URL 不应在重开时被追加链接样式；真正的链接保留其目标。
  if (!inLink) result = result.replace(/(https?):(?=\/\/)/giu, "$1&#58;");
  for (const marker of ["*", "_", "~"]) {
    // 标识符内部的下划线不是强调标记，不必改写源码。
    if (marker === "_" && !/(?:^|[^\p{L}\p{N}])_(?=\S)/u.test(result)) continue;
    if (result.indexOf(marker) !== result.lastIndexOf(marker)) {
      result = result.replaceAll(marker, "\\" + marker);
    }
  }
  if (atStart) {
    result = result
      .replace(
        /^( {0,3})(#{1,6}(?=\s|$)|>|[-+*](?=\s|$)|-(?=--+\s*$)|=(?==+\s*$))/u,
        "$1\\$2",
      )
      .replace(/^( {0,3}\d{1,9})([.)])(?=\s|$)/u, "$1\\$2");
  }
  return result;
}

function encodeInline(
  items: unknown[],
  tableCell = false,
  inLink = false,
): unknown[] {
  return items.map((item, index) => {
    if (!record(item)) return item;
    if (item.type === "inlineImage" && record(item.props)) {
      const alt = String(item.props.alt ?? "").replace(/[\\[\]]/gu, "\\$&");
      const url = String(item.props.url ?? "").replace(/[()\\]/gu, "\\$&");
      const title = item.props.title
        ? ` "${String(item.props.title).replace(/["\\]/gu, "\\$&")}"`
        : "";
      return { type: "text", text: `![${alt}](${url}${title})`, styles: {} };
    }
    if (item.type === "link" && Array.isArray(item.content))
      return { ...item, content: encodeInline(item.content, false, true) };
    if (
      item.type !== "text" ||
      typeof item.text !== "string" ||
      (record(item.styles) && item.styles.code)
    )
      return item;
    let text = escapeText(
      item.text,
      !inLink && !tableCell && index === 0,
      inLink,
    );
    // GFM 表格不允许物理换行。先转义普通文字中的标签，再把真实换行输出为 br。
    if (tableCell) text = text.replaceAll("\n", "<br>");
    // 段首缩进和表格填充会吞掉边缘空格。数字字符引用在其他 Markdown 阅读器中同样可读。
    if (!inLink) {
      if (index === 0)
        text = text.replace(/^ +/u, (spaces) => "&#32;".repeat(spaces.length));
      if (index === items.length - 1)
        text = text.replace(/ +$/u, (spaces) => "&#32;".repeat(spaces.length));
    }
    return text === item.text ? item : { ...item, text };
  });
}

export function encodeMarkdownText<T>(block: T): T {
  if (
    !record(block) ||
    block.type === "codeBlock" ||
    needsRichMarkdownHTML(block)
  )
    return block;
  const copy: Record<string, unknown> = { ...block };
  if (Array.isArray(block.content)) copy.content = encodeInline(block.content);
  if (
    block.type === "table" &&
    record(block.content) &&
    Array.isArray(block.content.rows)
  ) {
    copy.content = {
      ...block.content,
      rows: block.content.rows.map((row: unknown) => {
        if (!record(row) || !Array.isArray(row.cells)) return row;
        return {
          ...row,
          cells: row.cells.map((cell: unknown) =>
            record(cell) && Array.isArray(cell.content)
              ? { ...cell, content: encodeInline(cell.content, true) }
              : cell,
          ),
        };
      }),
    };
  }
  if (Array.isArray(block.children))
    copy.children = block.children.map(encodeMarkdownText);
  return copy as T;
}
