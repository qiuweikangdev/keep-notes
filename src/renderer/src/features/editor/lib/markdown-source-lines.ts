export interface MarkdownLine {
  ending: string;
  text: string;
}

export function splitMarkdownLines(markdown: string): MarkdownLine[] {
  const lines: MarkdownLine[] = [];
  let start = 0;

  while (start < markdown.length) {
    let lineBreakIndex = -1;
    for (let index = start; index < markdown.length; index += 1) {
      if (markdown[index] === "\r" || markdown[index] === "\n") {
        lineBreakIndex = index;
        break;
      }
    }

    if (lineBreakIndex < 0) {
      lines.push({ text: markdown.slice(start), ending: "" });
      break;
    }

    let ending = markdown[lineBreakIndex];
    if (ending === "\r" && markdown[lineBreakIndex + 1] === "\n") {
      ending = "\r\n";
    }
    lines.push({
      text: markdown.slice(start, lineBreakIndex),
      ending,
    });
    start = lineBreakIndex + ending.length;
  }

  return lines;
}

export interface MarkdownTableRow {
  cells: string[];
  prefix: string;
  suffix: string;
}

export function splitMarkdownTableRow(text: string): MarkdownTableRow | null {
  if (!text.includes("|")) return null;
  const prefix = text.match(/^[ \t]*\|/u)?.[0] ?? "";
  const cells: string[] = [];
  let start = prefix.length;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (char === "\\") {
      escaped = !escaped;
      continue;
    }
    if (char === "|" && !escaped) {
      cells.push(text.slice(start, index));
      start = index + 1;
    }
    escaped = false;
  }
  if (!prefix && !cells.length) return null;
  // 只把没有转义的最后一根管道当作可选边框，不能吞掉末格的字面竖线。
  const tail = text.slice(start);
  const suffix = cells.length && !tail.trim() ? "|" + tail : "";
  if (!suffix) cells.push(tail);
  return { cells, prefix, suffix };
}

export function preserveTableCellSpacing(
  sourceCell: string,
  editedCell: string,
) {
  const leadingWhitespace = sourceCell.match(/^\s*/u)?.[0] ?? "";
  if (leadingWhitespace.length === sourceCell.length) {
    const content = editedCell.trim();
    if (!content) return sourceCell;
    // 空单元格的首尾空白是同一段，不能重复拼接；填入内容时将原有空白分到两侧。
    const paddingBoundary = Math.ceil(sourceCell.length / 2);
    return `${sourceCell.slice(0, paddingBoundary)}${content}${sourceCell.slice(paddingBoundary)}`;
  }
  const trailingWhitespace = sourceCell.match(/\s*$/u)?.[0] ?? "";
  return `${leadingWhitespace}${editedCell.trim()}${trailingWhitespace}`;
}

/** 文件头属于源码，不参与正文的 Markdown 标题、分隔线和段落转换。 */
export function splitMarkdownHeader(markdown: string) {
  const bom = markdown.startsWith("\uFEFF") ? "\uFEFF" : "";
  const content = markdown.slice(bom.length);
  if (/^---[ \t]*(?:\r\n?|\n)/u.test(content)) {
    const end = /^(?:---|\.\.\.)[ \t]*(?:\r\n?|\n|$)/gmu;
    end.lastIndex = 3;
    const close = end.exec(content);
    if (
      !close &&
      /^---[ \t]*(?:\r\n?|\n)[^\s:#][^:\r\n]*:(?:[ \t]|$)/u.test(content)
    ) {
      return { header: bom, body: content, unclosed: true };
    }
    if (close) {
      const yaml = content.slice(3, close.index).trim();
      // 普通两条水平线之间的 Markdown 仍是正文。只识别空头或带映射键的 YAML。
      if (!yaml || /^[^\s:#][^:\r\n]*:(?:[ \t]|$)/mu.test(yaml)) {
        return {
          header: bom + content.slice(0, end.lastIndex),
          body: content.slice(end.lastIndex),
        };
      }
    }
  }
  return { header: bom, body: content };
}

export function getMarkdownFenceState(lines: MarkdownLine[]): boolean[] {
  const state: boolean[] = [];
  let openingFence: { character: "`" | "~"; length: number } | null = null;

  for (const line of lines) {
    state.push(openingFence !== null);
    if (openingFence) {
      const closing = line.text.match(/^ {0,3}(`{3,}|~{3,})\s*$/u)?.[1];
      if (
        closing &&
        closing[0] === openingFence.character &&
        closing.length >= openingFence.length
      )
        openingFence = null;
      continue;
    }

    const openingMatch = line.text.match(/^ {0,3}(`{3,}|~{3,})/u);
    if (openingMatch) {
      openingFence = {
        character: openingMatch[1][0] as "`" | "~",
        length: openingMatch[1].length,
      };
    }
  }

  return state;
}

const listPrefix = /^([ \t]*)([-+*]|\d+[.)])([ \t]+)(?:\[([ xX])\]([ \t]+))?/u;

function lineKey(text: string) {
  if (text.includes("|")) {
    const row = splitMarkdownTableRow(text);
    if (row) {
      const cells = row.cells.map((cell) => cell.trim());
      if (cells.every((cell) => /^:?-+:?$/u.test(cell)))
        return (
          "alignment:" + cells.map((cell) => cell.replace(/-+/u, "-")).join("|")
        );
      return "table:" + JSON.stringify(cells);
    }
  }
  return text
    .trimEnd()
    .replace(/^\u00a0+/u, "")
    .replace(
      listPrefix,
      (
        _match,
        indent: string,
        bullet: string,
        _space: string,
        check?: string,
      ) =>
        indent +
        (bullet.length === 1 ? "*" : bullet) +
        " " +
        (check ? `[${check.toLowerCase()}] ` : ""),
    );
}

function patchLine(source: string, before: string, after: string) {
  if (before.includes("|")) {
    const old = splitMarkdownTableRow(before);
    const next = splitMarkdownTableRow(after);
    const raw = splitMarkdownTableRow(source);
    if (old && next && raw && old.prefix && old.suffix) {
      if (
        old.cells.length !== next.cells.length ||
        old.cells.length !== raw.cells.length
      )
        return null;
      const cells = raw.cells.map((cell, index) =>
        old.cells[index].trim() === next.cells[index].trim()
          ? cell
          : preserveTableCellSpacing(cell, next.cells[index]),
      );
      return raw.prefix + cells.join("|") + raw.suffix;
    }
  }
  if (source === before) return after;
  const raw = source.match(listPrefix);
  const prefix = before.match(listPrefix);
  const nextPrefix = after.match(listPrefix);
  if (raw && prefix && nextPrefix && prefix[0] === nextPrefix[0]) {
    return (
      raw[0] +
      after.slice(prefix[0].length) +
      source.slice(source.trimEnd().length)
    );
  }
  if (before && source.trimEnd().replace(/^\u00a0+/u, "") === before)
    return source.replace(before, () => after);
  return null;
}

/**
 * 常见的逐行编辑直接在原文上打补丁。只有能确定原位置的行才可替换，避免因另一块
 * 在有损导出中缺少属性，转而重写整份文件。增删、换序及歧义仍交给结构化保留路径。
 */
export function patchMarkdownLines(
  source: string,
  baseline: string,
  edited: string,
): string | null {
  const before = splitMarkdownLines(baseline);
  const after = splitMarkdownLines(edited);
  if (before.length !== after.length || before.length === 0) return null;
  const fenced = getMarkdownFenceState(before);
  const changes: number[] = [];
  for (let index = 0; index < before.length; index++) {
    const old = before[index].text;
    const next = after[index].text;
    if (old === next) continue;
    if (fenced[index]) return null;
    if (old.startsWith(">") && next.endsWith("\\") !== old.endsWith("\\"))
      return null;
    // 整列宽度变化导致的填充位移不属于单元格内容。
    if (
      old.startsWith("|") &&
      next.startsWith("|") &&
      lineKey(old) === lineKey(next)
    )
      continue;
    if (
      !old.trim() ||
      !next.trim() ||
      changes.length >= 32 ||
      (before.length === 1 && Math.max(old.length, next.length) > 2048) ||
      /^(?:[ \t]*[`~]{3,}|<!-- keep-notes:)/u.test(old)
    )
      return null;
    changes.push(index);
  }
  if (!changes.length) return null;
  const lines = splitMarkdownLines(source);
  const sourceFences = getMarkdownFenceState(lines);
  const lookup = (rows: MarkdownLine[], inside: boolean[]) => {
    const keys = new Map<string, number>();
    let emptyLists = 0;
    for (const [index, row] of rows.entries()) {
      if (inside[index]) continue;
      if (/^[ \t]*[-+*][ \t]*$/u.test(row.text)) emptyLists++;
      const key = lineKey(row.text);
      keys.set(key, keys.has(key) ? -1 : index);
    }
    return { keys, emptyLists };
  };
  const original = lookup(lines, sourceFences);
  const previous = lookup(before, fenced);
  if (original.emptyLists !== previous.emptyLists) return null;
  let last = -1;
  for (const index of changes) {
    const old = before[index].text;
    const key = lineKey(old);
    const target = original.keys.get(key);
    if (
      target === undefined ||
      target <= last ||
      previous.keys.get(key) !== index
    )
      return null;
    // 基线将相邻行视为同一段时，段内断行和嵌套缩进必须继续校验原有边界。
    if (
      before[index - 1]?.text.trim() &&
      !lines[target - 1]?.text.trim() &&
      !/^([-+*]|\d+[.)])\s/u.test(old)
    )
      return null;
    const text = patchLine(lines[target].text, old, after[index].text);
    if (text === null) return null;
    lines[target].text = text;
    last = target;
  }
  return lines.map((line) => line.text + line.ending).join("");
}
