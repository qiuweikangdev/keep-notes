import { diffArrays, diffChars, type Change } from "diff";
import MarkdownIt from "markdown-it";
import { encodeMarkdownText } from "./markdown-literal-text";
import {
  getMarkdownFenceState,
  patchMarkdownLines,
  preserveTableCellSpacing,
  splitMarkdownHeader,
  splitMarkdownLines,
  splitMarkdownTableRow,
  type MarkdownLine,
  type MarkdownTableRow,
} from "./markdown-source-lines";

import { CODE_BLOCK_LANGUAGE_OPTIONS } from "./editor-code-block-languages";
import {
  needsRichMarkdownHTML,
  parseRichMarkdownHTML,
  serializeRichMarkdownHTML,
} from "./markdown-rich-blocks";

export interface MarkdownParser<TBlock> {
  tryParseMarkdownToBlocks(markdown: string): Promise<TBlock[]> | TBlock[];
  tryParseHTMLToBlocks?(html: string): Promise<TBlock[]> | TBlock[];
}

export interface MarkdownSerializer<TBlock> {
  blocksToMarkdownLossy(blocks: TBlock[]): Promise<string> | string;
  blocksToFullHTML?(blocks: TBlock[]): Promise<string> | string;
  blocksToHTMLLossy?(blocks: TBlock[]): Promise<string> | string;
}

interface MarkdownTreeBlock {
  children?: MarkdownTreeBlock[];
  type?: unknown;
}

interface QuoteListDescriptor {
  itemCount: number;
  quoteOrdinal: number;
}

export function markdownEquals(left: string, right: string): boolean {
  return left === right;
}

interface SourceBoundaryMap {
  left: number[];
  right: number[];
}

interface MarkdownEdit {
  start: number;
  end: number;
  replacement: string;
}

const SOURCE_PRESERVATION_DIFF_CHAR_LIMIT = 16_000;
const SOURCE_PRESERVATION_DIFF_OPTIONS = { maxEditLength: 512, timeout: 8 };
const LARGE_DOC_LIST_PRESERVE_LIMIT = 8_000;
const MARKDOWN_SERIALIZATION_BATCH_SIZE = 24;
const LARGE_MARKDOWN_PARSE_THRESHOLD = 30_000;
const MARKDOWN_PARSE_BATCH_LENGTH = 10_000;
const ROOT_UNORDERED_LIST_LINE_PATTERN = /^([ \t]{0,3})([-+*])([ \t]+)(.*)$/u;
const UNORDERED_LIST_LINE_PATTERN = /^([ \t]*)([-+*])([ \t]+)(.*)$/u;
const FENCED_CODE_LINE_PATTERN = /^ {0,3}(```+|~~~+)/u;
const FENCED_CODE_OPENING_PATTERN = /^( {0,3})(```+|~~~+)(.*)$/u;
const EMPTY_LIST_ITEM_CONTAINER_MARKER = "<!-- keep-notes:empty-list-item -->";
const SERIALIZED_TABLE_ROW_PATTERN = /^\s*\|.*\|\s*$/u;
const SERIALIZED_TABLE_SEPARATOR_PATTERN = /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/u;

interface FencedCodeLanguageCandidate {
  canonicalId: string;
  value: string;
}

const FENCED_CODE_LANGUAGE_CANDIDATES: FencedCodeLanguageCandidate[] =
  CODE_BLOCK_LANGUAGE_OPTIONS.flatMap((language) =>
    [language.id, ...language.aliases].map((value) => ({
      canonicalId: language.id,
      value,
    })),
  ).toSorted((left, right) => right.value.length - left.value.length);

interface SerializedFencedCodeBoundary {
  firstLine: string;
  info: string;
}

interface UnorderedListItemLine {
  content: string;
  indent: string;
  lineIndex: number;
  marker: string;
  spacing: string;
}

interface UnorderedListRun {
  endLineIndex: number;
  items: UnorderedListItemLine[];
  startLineIndex: number;
}

function createSourceBoundaryMap(
  baseline: string,
  source: string,
): SourceBoundaryMap | null {
  const changes = diffChars(baseline, source, SOURCE_PRESERVATION_DIFF_OPTIONS);
  if (!changes) return null;
  const left: number[] = [];
  const right: number[] = [];
  left.length = baseline.length + 1;
  right.length = baseline.length + 1;
  let baselineOffset = 0;
  let sourceOffset = 0;

  for (const change of changes) {
    if (change.added) {
      left[baselineOffset] ??= sourceOffset;
      sourceOffset += change.value.length;
      right[baselineOffset] = sourceOffset;
      continue;
    }

    if (change.removed) {
      for (let index = 0; index <= change.value.length; index += 1) {
        const boundary = baselineOffset + index;
        left[boundary] ??= sourceOffset;
        right[boundary] ??= sourceOffset;
      }
      baselineOffset += change.value.length;
      continue;
    }

    for (let index = 0; index <= change.value.length; index += 1) {
      const boundary = baselineOffset + index;
      const mappedOffset = sourceOffset + index;
      left[boundary] ??= mappedOffset;
      right[boundary] = mappedOffset;
    }
    baselineOffset += change.value.length;
    sourceOffset += change.value.length;
  }

  left[baseline.length] ??= source.length;
  right[baseline.length] ??= source.length;
  return { left, right };
}

function getBoundaryContextScore(
  baseline: string,
  source: string,
  baselineOffset: number,
  sourceOffset: number,
): number {
  const contextLength = 48;
  let score = 0;

  for (
    let distance = 1;
    distance <= contextLength &&
    baselineOffset - distance >= 0 &&
    sourceOffset - distance >= 0;
    distance += 1
  ) {
    if (
      baseline[baselineOffset - distance] !== source[sourceOffset - distance]
    ) {
      break;
    }
    score += 1;
  }

  for (
    let distance = 0;
    distance < contextLength &&
    baselineOffset + distance < baseline.length &&
    sourceOffset + distance < source.length;
    distance += 1
  ) {
    if (
      baseline[baselineOffset + distance] !== source[sourceOffset + distance]
    ) {
      break;
    }
    score += 1;
  }

  return score;
}

function chooseSourceBoundary(
  baseline: string,
  source: string,
  boundaryMap: SourceBoundaryMap,
  baselineOffset: number,
): number {
  const candidates = new Set([
    boundaryMap.left[baselineOffset],
    boundaryMap.right[baselineOffset],
  ]);
  let selected = boundaryMap.left[baselineOffset] ?? 0;
  let selectedScore = -1;

  for (const candidate of candidates) {
    if (candidate === undefined) continue;
    const score = getBoundaryContextScore(
      baseline,
      source,
      baselineOffset,
      candidate,
    );
    if (score > selectedScore) {
      selected = candidate;
      selectedScore = score;
    }
  }

  return selected;
}

function collectMarkdownEdits(changes: Change[]): MarkdownEdit[] {
  const edits: MarkdownEdit[] = [];
  let baselineOffset = 0;
  let pending: MarkdownEdit | null = null;

  const flushPending = () => {
    if (pending) {
      edits.push(pending);
      pending = null;
    }
  };

  for (const change of changes) {
    if (!change.added && !change.removed) {
      flushPending();
      baselineOffset += change.value.length;
      continue;
    }

    pending ??= {
      start: baselineOffset,
      end: baselineOffset,
      replacement: "",
    };
    if (change.removed) {
      baselineOffset += change.value.length;
      pending.end = baselineOffset;
    } else {
      pending.replacement += change.value;
    }
  }
  flushPending();

  return edits;
}

function separateMisplacedTerminalLineEnding(
  baseline: string,
  edited: string,
  changes: Change[],
): Change[] {
  const baselineEnding = baseline.match(/(?:\r\n|\r|\n)$/u)?.[0];
  const editedEndingStart = edited.search(/(?:\r\n|\r|\n)$/u);
  if (!baselineEnding || editedEndingStart < 0) return changes;

  const baselineEndingStart = baseline.length - baselineEnding.length;
  const separated: Change[] = [];
  let baselineOffset = 0;
  let editedOffset = 0;

  for (const change of changes) {
    if (change.added || change.removed || !change.value) {
      separated.push(change);
      if (change.added) editedOffset += change.value.length;
      else if (change.removed) baselineOffset += change.value.length;
      else {
        baselineOffset += change.value.length;
        editedOffset += change.value.length;
      }
      continue;
    }

    let valueOffset = 0;
    while (valueOffset < change.value.length) {
      const currentBaselineOffset = baselineOffset + valueOffset;
      const currentEditedOffset = editedOffset + valueOffset;
      if (
        currentBaselineOffset === baselineEndingStart &&
        currentEditedOffset !== editedEndingStart &&
        change.value.startsWith(baselineEnding, valueOffset)
      ) {
        // 基线末尾换行若对应到新内容中间，拆成删除/插入，避免 diff 把它当成可复用边界。
        separated.push({
          count: baselineEnding.length,
          added: false,
          removed: true,
          value: baselineEnding,
        });
        separated.push({
          count: baselineEnding.length,
          added: true,
          removed: false,
          value: baselineEnding,
        });
        valueOffset += baselineEnding.length;
        continue;
      }

      const distanceToBaselineEnding =
        baselineEndingStart - currentBaselineOffset;
      const segmentLength =
        distanceToBaselineEnding > 0 &&
        distanceToBaselineEnding < change.value.length - valueOffset
          ? distanceToBaselineEnding
          : change.value.length - valueOffset;
      separated.push({
        count: segmentLength,
        added: false,
        removed: false,
        value: change.value.slice(valueOffset, valueOffset + segmentLength),
      });
      valueOffset += segmentLength;
    }

    baselineOffset += change.value.length;
    editedOffset += change.value.length;
  }

  return separated;
}

function locateExactChangedText(
  source: string,
  oldText: string,
  expectedOffset: number,
): number | null {
  if (!oldText) return expectedOffset;

  const searchStart = Math.max(0, expectedOffset - 160);
  const searchEnd = Math.min(
    source.length,
    expectedOffset + oldText.length + 160,
  );
  const localSource = source.slice(searchStart, searchEnd);
  let localIndex = localSource.indexOf(oldText);
  let bestOffset: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  while (localIndex >= 0) {
    const candidate = searchStart + localIndex;
    const distance = Math.abs(candidate - expectedOffset);
    if (distance < bestDistance) {
      bestOffset = candidate;
      bestDistance = distance;
    }
    localIndex = localSource.indexOf(oldText, localIndex + 1);
  }

  return bestOffset;
}

function hasUnclosedFencedCode(markdown: string): boolean {
  let openingFence: string | null = null;

  for (const line of splitMarkdownLines(markdown)) {
    if (openingFence) {
      if (getClosingFenceMatch(line.text, openingFence)) openingFence = null;
      continue;
    }

    const openingMatch = line.text.match(FENCED_CODE_LINE_PATTERN);
    if (openingMatch) openingFence = openingMatch[1];
  }

  return openingFence !== null;
}

function scanTrailingLineEndings(markdown: string, skipSpaces = false) {
  let start = markdown.length;
  let count = 0;
  // 只从末尾逆向扫描，CRLF 始终作为一个换行，避免正文中的连续换行触发正则回溯。
  while (start > 0) {
    let end = start;
    if (skipSpaces) {
      while (
        end > 0 &&
        (markdown[end - 1] === " " || markdown[end - 1] === "\t")
      )
        end--;
    }
    if (markdown[end - 1] === "\n")
      start = end - (markdown[end - 2] === "\r" ? 2 : 1);
    else if (markdown[end - 1] === "\r") start = end - 1;
    else break;
    count++;
  }
  return { start, count };
}

function normalizeExcessiveTrailingBlankLines(markdown: string): string {
  const { start, count } = scanTrailingLineEndings(markdown, true);
  if (count < 3) return markdown;

  const content = markdown.slice(0, start);
  // 未闭合围栏后的换行属于代码正文，不能按文档尾部空行压缩。
  if (hasUnclosedFencedCode(content)) return markdown;

  const lineEnding = markdown.startsWith("\r\n", start)
    ? "\r\n"
    : markdown[start];
  return `${content}${lineEnding}${lineEnding}`;
}

function preserveSourceEnding(source: string, edited: string): string {
  if (!edited) return edited;

  const sourceEnding = source.slice(scanTrailingLineEndings(source).start);
  return normalizeExcessiveTrailingBlankLines(
    edited.slice(0, scanTrailingLineEndings(edited).start) + sourceEnding,
  );
}

function findMarkupRegionEnd(
  lines: MarkdownLine[],
  startIndex: number,
): number | null {
  const openingMatch = lines[startIndex].text.match(
    /^\s*<([A-Za-z][A-Za-z0-9:.-]*)\b/u,
  );
  if (!openingMatch) return null;

  const tagName = openingMatch[1].toLowerCase();
  let openingClosed = false;
  let quote: "'" | '"' | null = null;
  let braceDepth = 0;

  for (let index = startIndex; index < lines.length; index += 1) {
    const text = lines[index].text;
    if (openingClosed) {
      if (text.toLowerCase().includes(`</${tagName}`)) return index;
      continue;
    }

    for (let offset = 0; offset < text.length; offset += 1) {
      const character = text[offset];
      if (quote) {
        if (character === quote && text[offset - 1] !== "\\") quote = null;
        continue;
      }
      if (character === "'" || character === '"') {
        quote = character;
        continue;
      }
      if (character === "{" || character === "[") {
        braceDepth += 1;
        continue;
      }
      if ((character === "}" || character === "]") && braceDepth > 0) {
        braceDepth -= 1;
        continue;
      }
      if (character !== ">" || braceDepth > 0) continue;

      const beforeClose = text.slice(0, offset).trimEnd();
      if (beforeClose.endsWith("/")) return index;
      openingClosed = true;
      if (
        text
          .slice(offset + 1)
          .toLowerCase()
          .includes(`</${tagName}`)
      ) {
        return index;
      }
      break;
    }
  }

  return null;
}

function normalizeMarkupSpacerLines(markdown: string): string {
  const lines = splitMarkdownLines(markdown);
  let openingFence: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (openingFence) {
      if (getClosingFenceMatch(line.text, openingFence)) openingFence = null;
      continue;
    }

    const openingFenceMatch = line.text.match(FENCED_CODE_LINE_PATTERN);
    if (openingFenceMatch) {
      openingFence = openingFenceMatch[1];
      continue;
    }

    let regionEnd = findMarkupRegionEnd(lines, index);
    if (regionEnd === null || regionEnd === index) continue;

    // 浏览器运行时会在源码硬换行后额外导出一个空白行；每组间隔只去掉一个，
    // 因而用户原本保留的连续空行仍能按原数量回写。
    for (let cursor = index; cursor <= regionEnd; cursor += 1) {
      if (lines[cursor].ending && lines[cursor].text.endsWith("\\")) {
        lines[cursor].text = lines[cursor].text.slice(0, -1);
      }
      if (
        cursor > index &&
        cursor < regionEnd &&
        lines[cursor].text.trim() === "" &&
        lines[cursor - 1].text.trim() !== ""
      ) {
        let nextContentIndex = cursor + 1;
        while (
          nextContentIndex <= regionEnd &&
          lines[nextContentIndex].text.trim() === ""
        ) {
          nextContentIndex += 1;
        }
        if (nextContentIndex > regionEnd) continue;

        lines.splice(cursor, 1);
        regionEnd -= 1;
        cursor = nextContentIndex - 2;
      }
    }
    index = regionEnd;
  }

  return lines.map((line) => `${line.text}${line.ending}`).join("");
}

function normalizeMarkupHardBreaks(markdown: string): string {
  const lines = splitMarkdownLines(markdown);
  let openingFence: string | null = null;
  let paragraphStart: number | null = null;

  const flushParagraph = (endIndex: number) => {
    if (paragraphStart === null) return;
    const paragraphLines = lines.slice(paragraphStart, endIndex);
    const containsMarkup = paragraphLines.some((line) =>
      /<\/?[A-Za-z][A-Za-z0-9-]*/u.test(line.text),
    );
    const paragraphText = paragraphLines.map((line) => line.text).join("\n");
    const containsBracedSource =
      paragraphText.includes("{") && paragraphText.includes("}");

    if (containsMarkup || containsBracedSource) {
      // BlockNote 会把同一段落内的换行导出为 `\` 硬换行；源码文案应保留原始单换行。
      for (let index = paragraphStart; index < endIndex; index += 1) {
        const line = lines[index];
        if (line.ending && line.text.endsWith("\\")) {
          line.text = line.text.slice(0, -1);
        }
      }
    }
    paragraphStart = null;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (openingFence) {
      if (getClosingFenceMatch(line.text, openingFence)) {
        openingFence = null;
      }
      continue;
    }

    const openingMatch = line.text.match(FENCED_CODE_LINE_PATTERN);
    if (openingMatch) {
      flushParagraph(index);
      openingFence = openingMatch[1];
      continue;
    }

    if (line.text.trim() === "") {
      flushParagraph(index);
      continue;
    }
    paragraphStart ??= index;
  }

  flushParagraph(lines.length);
  return normalizeMarkupSpacerLines(
    lines.map((line) => `${line.text}${line.ending}`).join(""),
  );
}

function normalizeSerializedTableHardBreaks(markdown: string): string {
  const lines = splitMarkdownLines(markdown);
  const normalizedLines: MarkdownLine[] = [];
  let openingFence: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (openingFence) {
      normalizedLines.push(line);
      if (getClosingFenceMatch(line.text, openingFence)) openingFence = null;
      continue;
    }

    const openingMatch = line.text.match(FENCED_CODE_LINE_PATTERN);
    if (openingMatch) {
      openingFence = openingMatch[1];
      normalizedLines.push(line);
      continue;
    }

    if (!/^\s*\|/u.test(line.text) || !line.text.endsWith("\\")) {
      normalizedLines.push(line);
      continue;
    }

    let text = line.text;
    let ending = line.ending;
    let continuationIndex = index;
    while (text.endsWith("\\") && continuationIndex + 1 < lines.length) {
      const continuation = lines[continuationIndex + 1];
      text = `${text.slice(0, -1)}<br>${continuation.text}`;
      ending = continuation.ending;
      continuationIndex += 1;
    }

    if (/\|\s*$/u.test(text)) {
      // Markdown 表格行不能跨物理行；HTML 换行可被 GFM 和 BlockNote 稳定往返。
      normalizedLines.push({ ending, text });
      index = continuationIndex;
      continue;
    }

    normalizedLines.push(line);
  }

  return normalizedLines.map((line) => `${line.text}${line.ending}`).join("");
}

function normalizeSerializedTableBoundaries(markdown: string): string {
  const lines = splitMarkdownLines(markdown);
  const normalizedLines: MarkdownLine[] = [];
  let openingFence: string | null = null;
  let tableHasSeparator = false;

  for (const line of lines) {
    if (openingFence) {
      normalizedLines.push(line);
      if (getClosingFenceMatch(line.text, openingFence)) openingFence = null;
      continue;
    }

    const openingMatch = line.text.match(FENCED_CODE_LINE_PATTERN);
    if (openingMatch) {
      if (tableHasSeparator) {
        const previous = normalizedLines.at(-1);
        normalizedLines.push({
          ending: previous?.ending || line.ending || "\n",
          text: "",
        });
      }
      openingFence = openingMatch[1];
      tableHasSeparator = false;
      normalizedLines.push(line);
      continue;
    }

    if (
      !SERIALIZED_TABLE_ROW_PATTERN.test(line.text) &&
      !(tableHasSeparator && splitMarkdownTableRow(line.text))
    ) {
      if (tableHasSeparator && line.text.trim()) {
        const previous = normalizedLines.at(-1);
        // GFM 会把表格后的无管道普通文本继续当成数据行，必须补回块级空行。
        normalizedLines.push({
          ending: previous?.ending || line.ending || "\n",
          text: "",
        });
      }
      tableHasSeparator = false;
      normalizedLines.push(line);
      continue;
    }

    const isSeparator = SERIALIZED_TABLE_SEPARATOR_PATTERN.test(line.text);
    const header = normalizedLines.at(-1);
    if (
      isSeparator &&
      tableHasSeparator &&
      header &&
      SERIALIZED_TABLE_ROW_PATTERN.test(header.text) &&
      !SERIALIZED_TABLE_SEPARATOR_PATTERN.test(header.text)
    ) {
      // 旧版源码会把相邻表格直接拼接；在第二个分隔行前补回表头边界空行。
      normalizedLines.splice(-1, 0, {
        ending: header.ending || line.ending || "\n",
        text: "",
      });
    }

    if (isSeparator) tableHasSeparator = true;
    normalizedLines.push(line);
  }

  return normalizedLines.map((line) => `${line.text}${line.ending}`).join("");
}

function normalizeMarkdownLineEndings(value: string): string {
  return value.replace(/\r\n?/gu, "\n");
}

function repairSerializedTableBoundarySource(
  source: string,
  baseline: string,
): string | null {
  const normalized = normalizeSerializedTableBoundaries(source);
  if (normalized === source) return null;

  return normalizeMarkdownLineEndings(normalized) ===
    normalizeMarkdownLineEndings(baseline)
    ? normalized
    : null;
}

function getClosingFenceMatch(line: string, openingFence: string) {
  const match = line.match(FENCED_CODE_LINE_PATTERN);
  if (!match) return null;
  if (match[1][0] !== openingFence[0]) return null;
  if (match[1].length < openingFence.length) return null;
  // 关闭围栏后只允许空白，避免把代码块内的 fence-like 内容误判为结束位置。
  if (!/^[ \t]*$/u.test(line.slice(match[0].length))) return null;
  return match;
}

function findNextListLineIndex(
  lines: MarkdownLine[],
  startIndex: number,
): number | null {
  for (let index = startIndex; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.text.trim() === "") continue;
    return line.text.match(UNORDERED_LIST_LINE_PATTERN) ? index : null;
  }

  return null;
}

function collectUnorderedListRuns(lines: MarkdownLine[]): UnorderedListRun[] {
  const runs: UnorderedListRun[] = [];
  let openingFence: string | null = null;
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const fenceMatch: RegExpMatchArray | null = openingFence
      ? getClosingFenceMatch(line.text, openingFence)
      : line.text.match(FENCED_CODE_LINE_PATTERN);
    if (fenceMatch) {
      openingFence = openingFence ? null : fenceMatch[1];
      index += 1;
      continue;
    }

    // 列表 run 只能从 CommonMark 允许的根缩进开始；进入 run 后允许任意层级缩进。
    // 这样既支持第二层以上子列表，也不会把独立的四空格代码误判成列表。
    const match = openingFence
      ? null
      : line.text.match(ROOT_UNORDERED_LIST_LINE_PATTERN);
    if (!match) {
      index += 1;
      continue;
    }

    const run: UnorderedListRun = {
      endLineIndex: index + 1,
      items: [],
      startLineIndex: index,
    };

    while (index < lines.length) {
      const currentLine = lines[index];
      const currentMatch = currentLine.text.match(UNORDERED_LIST_LINE_PATTERN);
      if (currentMatch) {
        run.items.push({
          content: currentMatch[4],
          indent: currentMatch[1],
          lineIndex: index,
          marker: currentMatch[2],
          spacing: currentMatch[3],
        });
        index += 1;
        run.endLineIndex = index;
        continue;
      }

      if (
        currentLine.text.trim() === "" &&
        findNextListLineIndex(lines, index + 1) !== null
      ) {
        index += 1;
        run.endLineIndex = index;
        continue;
      }

      break;
    }

    runs.push(run);
  }

  return runs;
}

function getListRunContents(run: UnorderedListRun): string[] {
  return run.items.map((item) => item.content);
}

function getListItemContents(items: UnorderedListItemLine[]): string[] {
  return items.map((item) => item.content);
}

function collectUnorderedListItems(
  lines: MarkdownLine[],
): UnorderedListItemLine[] {
  return collectUnorderedListRuns(lines).flatMap((run) => run.items);
}

function getUnorderedListLineIndexes(lines: MarkdownLine[]): Set<number> {
  return new Set(
    collectUnorderedListItems(lines).map((item) => item.lineIndex),
  );
}

function hasSameContentOrder(left: string[], right: string[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      return item === right[index];
    })
  );
}

function hasSameContentMultiset(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;

  const counts = new Map<string, number>();
  for (const item of left) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  for (const item of right) {
    const count = counts.get(item);
    if (!count) return false;
    if (count === 1) {
      counts.delete(item);
    } else {
      counts.set(item, count - 1);
    }
  }

  return counts.size === 0;
}

function getListItemFormatBuckets(items: UnorderedListItemLine[]) {
  const buckets = new Map<string, UnorderedListItemLine[]>();

  for (const item of items) {
    const bucket = buckets.get(item.content);
    if (bucket) {
      bucket.push(item);
    } else {
      buckets.set(item.content, [item]);
    }
  }

  return buckets;
}

function takeListItemFormat(
  buckets: Map<string, UnorderedListItemLine[]>,
  fallbackItems: UnorderedListItemLine[],
  content: string,
  fallbackIndex: number,
) {
  const bucket = buckets.get(content);
  const matchedItem = bucket?.shift();
  if (matchedItem) return matchedItem;
  return fallbackItems[Math.min(fallbackIndex, fallbackItems.length - 1)];
}

function escapeRegExpText(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function hasJoinedListRunContent(
  sourceRun: UnorderedListRun,
  sourceContents: string[],
  contents: string[],
): boolean {
  const sourceItem = sourceRun.items[0];
  if (!sourceItem || sourceContents.length !== 1) return false;
  if (contents.length <= sourceRun.items.length) return false;

  const markerPattern = escapeRegExpText(sourceItem.marker);
  const contentPattern = contents
    .map(escapeRegExpText)
    .join(`${markerPattern}[ \\t]+`);
  return new RegExp(`^${contentPattern}$`, "u").test(sourceContents[0]);
}

function normalizeListMarkerSpacing(spacing: string): string {
  return spacing.includes("\t") ? spacing : " ";
}

function createListRunLinesFromSourceFormat(
  sourceLines: MarkdownLine[],
  sourceRun: UnorderedListRun,
  editedRun: UnorderedListRun,
): MarkdownLine[] {
  const lines: MarkdownLine[] = [];

  for (let index = 0; index < editedRun.items.length; index += 1) {
    const sourceItem =
      sourceRun.items[Math.min(index, sourceRun.items.length - 1)];
    const editedItem = editedRun.items[index];
    const sourceLine = sourceLines[sourceItem.lineIndex];
    const isLastEditedItem = index === editedRun.items.length - 1;
    const sourceRunEnding =
      sourceLines[sourceRun.items.at(-1)?.lineIndex ?? sourceItem.lineIndex]
        .ending;
    lines.push({
      ending: isLastEditedItem
        ? sourceRunEnding
        : sourceLine.ending || sourceRunEnding || "\n",
      // 列表层级属于编辑结果的结构，不能沿用旧源码对应位置的缩进。
      text: `${editedItem.indent}${sourceItem.marker}${normalizeListMarkerSpacing(sourceItem.spacing)}${editedItem.content}`,
    });

    const nextSourceItem = sourceRun.items[index + 1];
    if (!nextSourceItem) {
      // 在原本松散排列的列表末尾继续键入时延续最后一个同级间距。
      const previous = sourceRun.items.at(-2);
      if (
        !isLastEditedItem &&
        previous &&
        previous.indent === sourceItem.indent &&
        sourceItem.lineIndex - previous.lineIndex > 1 &&
        editedItem.indent === editedRun.items[index + 1].indent
      ) {
        lines.push({
          text: "",
          ending: sourceLine.ending || sourceRunEnding || "\n",
        });
      }
      continue;
    }

    for (
      let lineIndex = sourceItem.lineIndex + 1;
      lineIndex < nextSourceItem.lineIndex;
      lineIndex += 1
    ) {
      lines.push(sourceLines[lineIndex]);
    }
  }

  return lines;
}

function repairJoinedUnorderedListSource(
  source: string,
  baseline: string,
): string | null {
  const separatedSource = repairJoinedUnorderedListMarkers(source, true);
  if (separatedSource === null) return null;

  const sourceLines = splitMarkdownLines(separatedSource);
  const baselineLines = splitMarkdownLines(baseline);
  const sourceRuns = collectUnorderedListRuns(sourceLines);
  const baselineRuns = collectUnorderedListRuns(baselineLines);

  if (sourceRuns.length === 0 || sourceRuns.length !== baselineRuns.length) {
    return null;
  }

  const replacements: Array<{
    lines: MarkdownLine[];
    startLineIndex: number;
    endLineIndex: number;
  }> = [];

  for (let index = 0; index < sourceRuns.length; index += 1) {
    const sourceRun = sourceRuns[index];
    const baselineRun = baselineRuns[index];
    const sourceContents = getListRunContents(sourceRun);
    const baselineContents = getListRunContents(baselineRun);
    if (!hasSameContentOrder(sourceContents, baselineContents)) return null;

    // 部分列表项被拼接时，以富文本基线恢复层级，同时保留源码原有 marker 风格。
    replacements.push({
      endLineIndex: sourceRun.endLineIndex,
      lines: createListRunLinesFromSourceFormat(
        sourceLines,
        sourceRun,
        baselineRun,
      ),
      startLineIndex: sourceRun.startLineIndex,
    });
  }

  if (replacements.length === 0) return null;

  const nextLines = [...sourceLines];
  for (const replacement of replacements.toReversed()) {
    nextLines.splice(
      replacement.startLineIndex,
      replacement.endLineIndex - replacement.startLineIndex,
      ...replacement.lines,
    );
  }

  return preserveSourceEnding(
    source,
    nextLines.map((line) => `${line.text}${line.ending}`).join(""),
  );
}

function collectNonListSegments(
  lines: MarkdownLine[],
  runs: UnorderedListRun[],
) {
  let cursor = 0;
  const segments: string[] = [];
  for (const run of runs) {
    segments.push(
      lines
        .slice(cursor, run.startLineIndex)
        .map((line) => `${line.text}${line.ending}`)
        .join(""),
    );
    cursor = run.endLineIndex;
  }
  segments.push(
    lines
      .slice(cursor)
      .map((line) => `${line.text}${line.ending}`)
      .join(""),
  );
  return segments;
}

function preserveChangedUnorderedListStructure(
  source: string,
  baseline: string,
  edited: string,
): string | null {
  const sourceLines = splitMarkdownLines(source);
  const baselineLines = splitMarkdownLines(baseline);
  const editedLines = splitMarkdownLines(edited);
  const sourceRuns = collectUnorderedListRuns(sourceLines);
  const baselineRuns = collectUnorderedListRuns(baselineLines);
  const editedRuns = collectUnorderedListRuns(editedLines);
  const structureChanged =
    baselineRuns.length !== editedRuns.length ||
    baselineRuns.some((baselineRun, runIndex) => {
      const editedRun = editedRuns[runIndex];
      return (
        !editedRun ||
        baselineRun.items.length !== editedRun.items.length ||
        baselineRun.items.some(
          (item, itemIndex) =>
            item.indent !== editedRun.items[itemIndex]?.indent,
        )
      );
    });

  if (!structureChanged) return null;
  if (
    sourceRuns.length === 0 ||
    sourceRuns.length !== baselineRuns.length ||
    baselineRuns.length !== editedRuns.length
  ) {
    return preserveSourceEnding(source, edited);
  }

  const baselineSegments = collectNonListSegments(baselineLines, baselineRuns);
  const editedSegments = collectNonListSegments(editedLines, editedRuns);
  // 只重建列表会漏掉同一次保存中的代码或段落修改；存在列表外变更时采用完整编辑结果。
  if (
    baselineSegments.some((segment, index) => segment !== editedSegments[index])
  ) {
    return preserveSourceEnding(source, edited);
  }

  const replacements: Array<{
    lines: MarkdownLine[];
    startLineIndex: number;
    endLineIndex: number;
  }> = [];

  for (let index = 0; index < baselineRuns.length; index += 1) {
    const sourceRun = sourceRuns[index];
    const baselineRun = baselineRuns[index];
    const editedRun = editedRuns[index];
    if (
      !hasSameContentOrder(
        getListRunContents(sourceRun),
        getListRunContents(baselineRun),
      )
    ) {
      return preserveSourceEnding(source, edited);
    }

    replacements.push({
      endLineIndex: sourceRun.endLineIndex,
      lines: createListRunLinesFromSourceFormat(
        sourceLines,
        sourceRun,
        editedRun,
      ),
      startLineIndex: sourceRun.startLineIndex,
    });
  }

  const nextLines = [...sourceLines];
  for (const replacement of replacements.toReversed()) {
    nextLines.splice(
      replacement.startLineIndex,
      replacement.endLineIndex - replacement.startLineIndex,
      ...replacement.lines,
    );
  }

  // 新增、删除或缩进列表项属于块结构变更，直接按编辑器树重建，避免字符 diff 拼接换行。
  return preserveSourceEnding(
    source,
    nextLines.map((line) => `${line.text}${line.ending}`).join(""),
  );
}

function splitJoinedUnorderedListLine(
  line: MarkdownLine,
  allowWhitespaceSeparatedMarkers = false,
): MarkdownLine[] | null {
  const match = line.text.match(UNORDERED_LIST_LINE_PATTERN);
  if (!match) return null;

  const [, indent, marker, spacing, content] = match;
  const markerPattern = new RegExp(`${escapeRegExpText(marker)}[ \\t]+`, "gu");
  const segments: string[] = [];
  let segmentStart = 0;

  for (const markerMatch of content.matchAll(markerPattern)) {
    const markerIndex = markerMatch.index;
    if (markerIndex === undefined || markerIndex === 0) continue;
    if (
      !allowWhitespaceSeparatedMarkers &&
      !/\S/u.test(content[markerIndex - 1])
    ) {
      continue;
    }

    segments.push(content.slice(segmentStart, markerIndex).trimEnd());
    segmentStart = markerIndex + markerMatch[0].length;
  }

  if (segments.length === 0) return null;

  segments.push(content.slice(segmentStart));
  const markerSpacing = normalizeListMarkerSpacing(spacing);

  return segments.map((segment, index) => ({
    ending: index === segments.length - 1 ? line.ending : "\n",
    text: `${indent}${marker}${markerSpacing}${segment}`,
  }));
}

function repairJoinedUnorderedListMarkers(
  markdown: string,
  allowWhitespaceSeparatedMarkers = false,
): string | null {
  const lines = splitMarkdownLines(markdown);
  const listLineIndexes = getUnorderedListLineIndexes(lines);
  let openingFence: string | null = null;
  let changed = false;
  const nextLines: MarkdownLine[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch: RegExpMatchArray | null = openingFence
      ? getClosingFenceMatch(line.text, openingFence)
      : line.text.match(FENCED_CODE_LINE_PATTERN);
    if (fenceMatch) {
      openingFence = openingFence ? null : fenceMatch[1];
      nextLines.push(line);
      continue;
    }

    const repairedLines =
      openingFence || !listLineIndexes.has(index)
        ? null
        : splitJoinedUnorderedListLine(line, allowWhitespaceSeparatedMarkers);
    if (!repairedLines) {
      nextLines.push(line);
      continue;
    }

    changed = true;
    nextLines.push(...repairedLines);
  }

  if (!changed) return null;

  return preserveSourceEnding(
    markdown,
    nextLines.map((line) => `${line.text}${line.ending}`).join(""),
  );
}

export function repairMarkdownSourceBeforeParse(markdown: string): string {
  // 先截断异常的文档尾部换行，避免旧文件把海量空行交给后续解析和富文本渲染。
  const trailingBlankLinesRepaired =
    normalizeExcessiveTrailingBlankLines(markdown);
  const tableHardBreaksRepaired = normalizeSerializedTableHardBreaks(
    trailingBlankLinesRepaired,
  );
  // 打开历史文件时先补回表格块级边界，避免标准 GFM 把相邻表格或表格后的段落吞进同一张表。
  const tableBoundariesRepaired = normalizeSerializedTableBoundaries(
    tableHardBreaksRepaired,
  );
  // 无富文本基线时不猜测列表项或围栏信息是否损坏；语言后的说明也可能是合法元数据。
  return tableBoundariesRepaired;
}

function preserveReorderedUnorderedLists(
  source: string,
  baseline: string,
  edited: string,
): string | null {
  const sourceLines = splitMarkdownLines(source);
  const baselineLines = splitMarkdownLines(baseline);
  const editedLines = splitMarkdownLines(edited);
  const sourceRuns = collectUnorderedListRuns(sourceLines);
  const baselineRuns = collectUnorderedListRuns(baselineLines);
  const editedRuns = collectUnorderedListRuns(editedLines);

  if (
    sourceRuns.length === 0 ||
    sourceRuns.length !== baselineRuns.length ||
    baselineRuns.length !== editedRuns.length
  ) {
    return null;
  }

  const replacements: Array<{
    lines: MarkdownLine[];
    startLineIndex: number;
    endLineIndex: number;
  }> = [];

  for (let index = 0; index < sourceRuns.length; index += 1) {
    const sourceRun = sourceRuns[index];
    const baselineRun = baselineRuns[index];
    const editedRun = editedRuns[index];
    const sourceContents = getListRunContents(sourceRun);
    const baselineContents = getListRunContents(baselineRun);
    const editedContents = getListRunContents(editedRun);
    const sourceMatchesBaseline = hasSameContentOrder(
      sourceContents,
      baselineContents,
    );
    const sourceMatchesEdited = hasSameContentOrder(
      sourceContents,
      editedContents,
    );
    const sourceMatchesJoinedBaseline = hasJoinedListRunContent(
      sourceRun,
      sourceContents,
      baselineContents,
    );
    const sourceMatchesJoinedEdited = hasJoinedListRunContent(
      sourceRun,
      sourceContents,
      editedContents,
    );

    if (!hasSameContentMultiset(baselineContents, editedContents)) {
      return null;
    }
    if (
      !sourceMatchesBaseline &&
      !sourceMatchesEdited &&
      !sourceMatchesJoinedBaseline &&
      !sourceMatchesJoinedEdited
    ) {
      return null;
    }
    if (
      sourceMatchesBaseline &&
      hasSameContentOrder(baselineContents, editedContents)
    ) {
      continue;
    }

    // 拖拽保存可能和上一轮 baseline 交错；只要三方列表项集合一致，就用块级顺序重建，避免字符级 diff 把换行/标记映射错位。
    replacements.push({
      endLineIndex: editedRun.endLineIndex,
      lines: createListRunLinesFromSourceFormat(
        sourceLines,
        sourceRun,
        editedRun,
      ),
      startLineIndex: editedRun.startLineIndex,
    });
  }

  if (replacements.length === 0) return null;

  const nextLines = [...editedLines];
  for (const replacement of replacements.toReversed()) {
    nextLines.splice(
      replacement.startLineIndex,
      replacement.endLineIndex - replacement.startLineIndex,
      ...replacement.lines,
    );
  }

  return preserveSourceEnding(
    source,
    nextLines.map((line) => `${line.text}${line.ending}`).join(""),
  );
}

function preserveMovedUnorderedListItemsAcrossBlocks(
  source: string,
  baseline: string,
  edited: string,
): string | null {
  const sourceLines = splitMarkdownLines(source);
  const baselineLines = splitMarkdownLines(baseline);
  const editedLines = splitMarkdownLines(edited);
  const sourceItems = collectUnorderedListItems(sourceLines);
  const baselineItems = collectUnorderedListItems(baselineLines);
  const editedItems = collectUnorderedListItems(editedLines);
  const sourceContents = getListItemContents(sourceItems);
  const baselineContents = getListItemContents(baselineItems);
  const editedContents = getListItemContents(editedItems);
  const listShapeChanged =
    !hasSameContentOrder(baselineContents, editedContents) ||
    baselineItems.some((item, index) => {
      return item.lineIndex !== editedItems[index]?.lineIndex;
    });

  if (baselineItems.length < 2 || editedItems.length !== baselineItems.length) {
    return null;
  }
  if (
    sourceItems.length !== baselineItems.length ||
    !hasSameContentMultiset(baselineContents, editedContents)
  ) {
    return null;
  }
  if (
    !hasSameContentMultiset(sourceContents, baselineContents) &&
    !hasSameContentMultiset(sourceContents, editedContents)
  ) {
    return null;
  }

  const formatBuckets = getListItemFormatBuckets(sourceItems);
  const editedListLineIndexes = new Set(
    editedItems.map((item) => item.lineIndex),
  );
  let openingFence: string | null = null;
  let changed = false;
  let editedItemIndex = 0;
  const nextLines = editedLines.map((line, lineIndex) => {
    const isInsideFence = openingFence !== null;
    const fenceMatch: RegExpMatchArray | null = openingFence
      ? getClosingFenceMatch(line.text, openingFence)
      : line.text.match(FENCED_CODE_LINE_PATTERN);
    const editedMatch =
      isInsideFence || !editedListLineIndexes.has(lineIndex)
        ? null
        : line.text.match(UNORDERED_LIST_LINE_PATTERN);
    let nextText = line.text;

    if (editedMatch) {
      const sourceItem = takeListItemFormat(
        formatBuckets,
        sourceItems,
        editedMatch[4],
        editedItemIndex,
      );
      const sourceMarkerSpacing = normalizeListMarkerSpacing(
        sourceItem.spacing,
      );
      nextText = `${editedMatch[1]}${sourceItem.marker}${sourceMarkerSpacing}${editedMatch[4]}`;
      changed ||= nextText !== line.text;
      editedItemIndex += 1;
    }

    if (fenceMatch) {
      openingFence = openingFence ? null : fenceMatch[1];
    }

    return {
      ending: line.ending,
      text: nextText,
    };
  });

  if (!changed && !listShapeChanged) return null;

  // 列表跨标题/普通块拖动时 run 数会变化，不能再用字符级 diff 映射源码。
  return preserveSourceEnding(
    source,
    nextLines.map((line) => `${line.text}${line.ending}`).join(""),
  );
}

function preserveLargeDocumentListMarkers(source: string, edited: string) {
  const sourceLines = splitMarkdownLines(source);
  const editedLines = splitMarkdownLines(edited);
  if (sourceLines.length !== editedLines.length) {
    return preserveSourceEnding(source, edited);
  }

  const sourceListLineIndexes = getUnorderedListLineIndexes(sourceLines);
  const editedListLineIndexes = getUnorderedListLineIndexes(editedLines);
  let openingFence: string | null = null;
  const result = editedLines
    .map((editedLine, index) => {
      const sourceLine = sourceLines[index];
      const isInsideFence = openingFence !== null;
      const openingFenceMatch = openingFence
        ? getClosingFenceMatch(sourceLine.text, openingFence)
        : sourceLine.text.match(FENCED_CODE_LINE_PATTERN);
      const sourceListMatch = sourceLine.text.match(
        UNORDERED_LIST_LINE_PATTERN,
      );
      const editedListMatch = editedLine.text.match(
        UNORDERED_LIST_LINE_PATTERN,
      );
      let nextText = editedLine.text;

      if (
        !isInsideFence &&
        sourceListLineIndexes.has(index) &&
        editedListLineIndexes.has(index) &&
        sourceListMatch &&
        editedListMatch
      ) {
        // 大文档不做字符级 diff，但仍保留源码中已有的无序列表标记。
        nextText = `${editedListMatch[1]}${sourceListMatch[2]}${editedListMatch[3]}${editedListMatch[4]}`;
      }

      if (openingFenceMatch) {
        openingFence = openingFence ? null : openingFenceMatch[1];
      }

      return `${nextText}${sourceLine.ending || editedLine.ending}`;
    })
    .join("");

  return preserveSourceEnding(source, result);
}

function getListLineSignature(text: string, quoted: boolean): string | null {
  if (quoted && !/^> ?/u.test(text)) return null;
  const content = quoted ? text.replace(/^> ?/u, "") : text;
  const match = content.match(/^([ \t]*)[-+*][ \t]+(.*)$/u);
  if (!match) return null;

  return `${match[1].length}:${match[2]}`;
}

function repairEmptyQuoteChildListSource(
  markdown: string,
  serialized: string,
): string {
  const serializedLines = splitMarkdownLines(serialized);
  const quotedRuns: string[][] = [];

  for (let index = 0; index < serializedLines.length; index += 1) {
    const signatures: string[] = [];
    while (index < serializedLines.length) {
      const signature = getListLineSignature(serializedLines[index].text, true);
      if (!signature) break;
      signatures.push(signature);
      index += 1;
    }
    if (signatures.length > 0) quotedRuns.push(signatures);
  }
  if (quotedRuns.length === 0) return markdown;

  const sourceLines = splitMarkdownLines(markdown);
  for (const quotedRun of quotedRuns) {
    for (let listStart = 0; listStart < sourceLines.length; listStart += 1) {
      const sourceSignatures = quotedRun.map((_, offset) =>
        getListLineSignature(
          sourceLines[listStart + offset]?.text ?? "",
          false,
        ),
      );
      if (
        sourceSignatures.some((signature) => signature === null) ||
        sourceSignatures.some(
          (signature, offset) => signature !== quotedRun[offset],
        )
      ) {
        continue;
      }

      let quoteIndex = listStart - 1;
      while (quoteIndex >= 0 && sourceLines[quoteIndex].text.trim() === "") {
        quoteIndex -= 1;
      }
      if (quoteIndex < 0 || !/^>\s*$/u.test(sourceLines[quoteIndex].text)) {
        continue;
      }

      const quotedListLines = sourceLines
        .slice(listStart, listStart + quotedRun.length)
        .map((line) => ({
          ...line,
          text: `> ${line.text.replace(/^([ \t]*)[-+*]([ \t]+)/u, "$1-$2")}`,
        }));

      // 旧源码中的空引用占位与外层列表属于同一个富文本父引用，合并回标准引用列表。
      sourceLines.splice(
        quoteIndex,
        listStart + quotedRun.length - quoteIndex,
        ...quotedListLines,
      );
      break;
    }
  }

  return sourceLines.map((line) => `${line.text}${line.ending}`).join("");
}

function normalizeFencedCodeInfo(info: string): string {
  const normalized = info.trim().toLowerCase();
  return (
    FENCED_CODE_LANGUAGE_CANDIDATES.find(
      ({ value }) => value.toLowerCase() === normalized,
    )?.canonicalId ?? normalized
  );
}

function fencedCodeInfosMatch(left: string, right: string): boolean {
  return normalizeFencedCodeInfo(left) === normalizeFencedCodeInfo(right);
}

function collectSerializedFencedCodeBoundaries(
  markdown: string,
): Array<SerializedFencedCodeBoundary | null> {
  const lines = splitMarkdownLines(markdown);
  const boundaries: Array<SerializedFencedCodeBoundary | null> = [];
  let openingFence: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (openingFence) {
      if (getClosingFenceMatch(line.text, openingFence)) {
        openingFence = null;
      }
      continue;
    }

    const openingMatch = line.text.match(FENCED_CODE_OPENING_PATTERN);
    if (!openingMatch) continue;

    openingFence = openingMatch[2];
    const nextLine = lines[index + 1];
    boundaries.push(
      !nextLine || getClosingFenceMatch(nextLine.text, openingFence)
        ? null
        : {
            firstLine: nextLine.text,
            info: openingMatch[3].trimStart(),
          },
    );
  }

  return boundaries;
}

function repairJoinedFencedCodeAfterPreserve(
  markdown: string,
  serialized: string,
): string {
  const serializedBoundaries =
    collectSerializedFencedCodeBoundaries(serialized);
  if (serializedBoundaries.length === 0) return markdown;

  const lines = splitMarkdownLines(markdown);
  const repairedLines: MarkdownLine[] = [];
  let boundaryIndex = 0;
  let changed = false;
  let openingFence: string | null = null;

  for (const line of lines) {
    if (openingFence) {
      if (getClosingFenceMatch(line.text, openingFence)) {
        openingFence = null;
      }
      repairedLines.push(line);
      continue;
    }

    const openingMatch = line.text.match(FENCED_CODE_OPENING_PATTERN);
    if (!openingMatch) {
      repairedLines.push(line);
      continue;
    }

    openingFence = openingMatch[2];
    const serializedBoundary = serializedBoundaries[boundaryIndex] ?? null;
    boundaryIndex += 1;
    if (!serializedBoundary?.firstLine) {
      repairedLines.push(line);
      continue;
    }

    const rawInfo = openingMatch[3];
    const leadingWhitespaceLength = rawInfo.length - rawInfo.trimStart().length;
    const leadingWhitespace = rawInfo.slice(0, leadingWhitespaceLength);
    const candidateInfoAndFirstLine = rawInfo.slice(leadingWhitespaceLength);
    if (!candidateInfoAndFirstLine.endsWith(serializedBoundary.firstLine)) {
      repairedLines.push(line);
      continue;
    }

    const candidateInfo = candidateInfoAndFirstLine.slice(
      0,
      -serializedBoundary.firstLine.length,
    );
    if (!fencedCodeInfosMatch(candidateInfo, serializedBoundary.info)) {
      repairedLines.push(line);
      continue;
    }

    // 仅当本次序列化结果证明语言与首行原本分开时，恢复被源码合并吞掉的换行。
    repairedLines.push({
      ending: line.ending || "\n",
      text: `${openingMatch[1]}${openingMatch[2]}${leadingWhitespace}${candidateInfo}`,
    });
    repairedLines.push({
      ending: line.ending,
      text: serializedBoundary.firstLine,
    });
    changed = true;
  }

  if (!changed) return markdown;

  return preserveSourceEnding(
    markdown,
    repairedLines.map((line) => `${line.text}${line.ending}`).join(""),
  );
}

function repairMarkdownSourceAfterPreserve(
  source: string,
  markdown: string,
  serialized: string,
) {
  const sourceEndingPreserved = preserveSourceEnding(source, markdown);
  const fencedCodeSeparated = repairJoinedFencedCodeAfterPreserve(
    sourceEndingPreserved,
    serialized,
  );
  const normalized = normalizeUnorderedListMarkers(
    source,
    repairMarkdownSourceBeforeParse(fencedCodeSeparated),
  );
  return repairEmptyQuoteChildListSource(normalized, serialized);
}

function isMarkupTagOpener(source: string, offset: number): boolean {
  const candidate = source.slice(offset + 1);
  if (/^[A-Za-z][A-Za-z\d+.-]*:\/\//u.test(candidate)) return false;
  if (/^(?:!--|!DOCTYPE\b|\?xml\b)/iu.test(candidate)) return true;

  return /^\/?[A-Za-z][A-Za-z\d_.:-]*(?=[\s/>]|$)/u.test(candidate);
}

function lineContainsMarkupForParser(
  source: string,
  inlineCodeFenceLength: { current: number },
  protectInline: (offset: number) => void,
  allowTableBreaks = false,
): boolean {
  for (let offset = 0; offset < source.length; ) {
    if (source[offset] === "`" && source[offset - 1] !== "\\") {
      let runLength = 1;
      while (source[offset + runLength] === "`") runLength += 1;
      if (inlineCodeFenceLength.current === 0) {
        inlineCodeFenceLength.current = runLength;
      } else if (inlineCodeFenceLength.current === runLength) {
        inlineCodeFenceLength.current = 0;
      }
      offset += runLength;
      continue;
    }

    if (
      inlineCodeFenceLength.current === 0 &&
      source[offset] === "&" &&
      /^&#(?:32|33|38|58|60);/u.test(source.slice(offset, offset + 5))
    ) {
      protectInline(offset);
    }
    if (
      inlineCodeFenceLength.current === 0 &&
      source[offset] === "<" &&
      isMarkupTagOpener(source, offset)
    ) {
      const tableBreak = allowTableBreaks
        ? source.slice(offset).match(/^<br\s*\/?>/iu)
        : null;
      if (tableBreak) {
        offset += tableBreak[0].length;
        continue;
      }
      // 只有行首标签才启动整段源码保护。泛型或行内 HTML 只需隐藏左尖括号，
      // 否则标题符、表格竖线和后续列表也会被当作普通正文。
      if (offset === source.search(/\S/u)) return true;
      protectInline(offset);
    }
    offset += 1;
  }

  return false;
}

interface ProtectedMarkup {
  literalReplacements: ReadonlyMap<string, string>;
  continuationMarker: string;
  markdown: string;
  replacements: ReadonlyMap<string, string>;
}

function protectMarkupForParser(markdown: string): ProtectedMarkup {
  const lines = splitMarkdownLines(markdown);
  const inlineCodeFenceLength = { current: 0 };
  const inlineOffsets = new Map<MarkdownLine, Set<number>>();
  const protectedLines: boolean[] = [];
  let openingFence: string | null = null;
  let markupBlockActive = false;

  // 只保护正文中的源码段；围栏代码、缩进代码、行内代码和自动链接继续交给原 Markdown 规则。
  for (const line of lines) {
    if (!line.text.trim()) {
      markupBlockActive = false;
      inlineCodeFenceLength.current = 0;
      protectedLines.push(false);
      continue;
    }

    const fenceMatch: RegExpMatchArray | null = openingFence
      ? getClosingFenceMatch(line.text, openingFence)
      : line.text.match(FENCED_CODE_LINE_PATTERN);
    if (fenceMatch) {
      openingFence = openingFence ? null : fenceMatch[1];
      markupBlockActive = false;
      inlineCodeFenceLength.current = 0;
      protectedLines.push(false);
      continue;
    }
    if (openingFence) {
      protectedLines.push(false);
      continue;
    }

    const listPrefix = line.text.match(
      /^\s*(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u,
    )?.[0];
    if (
      listPrefix &&
      line.text.slice(listPrefix.length).trimEnd() ===
        EMPTY_LIST_ITEM_CONTAINER_MARKER
    ) {
      protectedLines.push(false);
      continue;
    }

    if (
      !markupBlockActive &&
      !/^(?: {4}|\t)/u.test(line.text) &&
      lineContainsMarkupForParser(
        line.text,
        inlineCodeFenceLength,
        (offset) => {
          const offsets = inlineOffsets.get(line) ?? new Set<number>();
          offsets.add(offset);
          inlineOffsets.set(line, offsets);
        },
        /^\s*\|.*\|\s*$/u.test(line.text),
      )
    ) {
      markupBlockActive = true;
    }
    protectedLines.push(markupBlockActive);
  }

  if (!protectedLines.includes(true) && !inlineOffsets.size) {
    return {
      continuationMarker: "",
      markdown,
      replacements: new Map(),
      literalReplacements: new Map(),
    };
  }

  // 临时私有字符让 BlockNote 无法把 JSX/HTML 解释成标签；解析后按字符映射无损还原。
  const sourceCharacters = new Set(Array.from(markdown));
  const literalReplacements = new Map<string, string>();
  const encodedCharacters = new Map<string, string>();
  const replacements = new Map<string, string>();
  let nextPrivateCodePoint = 0xf0000;
  const takePrivateCharacter = () => {
    let character = String.fromCodePoint(nextPrivateCodePoint);
    while (sourceCharacters.has(character) || replacements.has(character)) {
      nextPrivateCodePoint += 1;
      character = String.fromCodePoint(nextPrivateCodePoint);
    }
    nextPrivateCodePoint += 1;
    return character;
  };
  const continuationMarker = takePrivateCharacter();
  const encodeCharacter = (character: string) => {
    const existing = encodedCharacters.get(character);
    if (existing) return existing;

    const encoded = takePrivateCharacter();
    encodedCharacters.set(character, encoded);
    replacements.set(encoded, character);
    return encoded;
  };
  const protectedMarkdown = lines
    .map((line, index) => {
      const offsets = inlineOffsets.get(line);
      if (offsets) {
        const text = line.text.replace(
          /<|&#(?:32|33|38|58|60);/gu,
          (value, offset: number) => {
            if (!offsets.has(offset)) return value;
            if (value === "<") return encodeCharacter(value);
            // HTML 和 Markdown 两条解析路径处理实体的顺序不同。先保护，等链接和换行识别结束再解码。
            const marker = encodeCharacter(value);
            replacements.delete(marker);
            literalReplacements.set(
              marker,
              String.fromCharCode(Number(value.slice(2, -1))),
            );
            return marker;
          },
        );
        return text + line.ending;
      }
      if (!protectedLines[index]) return `${line.text}${line.ending}`;

      const prefix = protectedLines[index - 1] ? continuationMarker : "";
      const encoded = Array.from(line.text, encodeCharacter).join("");
      const hardBreak = line.ending && protectedLines[index + 1] ? "  " : "";
      return `${prefix}${encoded}${hardBreak}${line.ending}`;
    })
    .join("");

  return {
    continuationMarker,
    markdown: protectedMarkdown,
    replacements,
    literalReplacements,
  };
}

function restoreProtectedMarkup<T>(
  value: T,
  continuationMarker: string,
  replacements: ReadonlyMap<string, string>,
): T {
  if (typeof value === "string") {
    // BlockNote 会在硬换行后补一个空格，借助续行标记只移除这一个解析器附加字符。
    const normalized = value
      .replaceAll(` ${continuationMarker}`, continuationMarker)
      .replaceAll(continuationMarker, "");
    return Array.from(
      normalized,
      (character) => replacements.get(character) ?? character,
    ).join("") as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      restoreProtectedMarkup(item, continuationMarker, replacements),
    ) as T;
  }
  if (!isRecord(value)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      restoreProtectedMarkup(item, continuationMarker, replacements),
    ]),
  ) as T;
}

/**
 * 规范化无序列表标记，解决 BlockNote 序列化器硬编码 marker = "* " 的问题。
 * 当源文件只使用 - 或 + 作为列表标记时，将结果中被 BlockNote 改写的 * 还原为源文件的标记。
 * 如果源文件混合使用了多种标记，不做规范化以避免误改。
 */
function normalizeUnorderedListMarkers(source: string, result: string): string {
  const sourceLines = splitMarkdownLines(source);
  let hasDash = false;
  let hasStar = false;
  let hasPlus = false;

  for (const item of collectUnorderedListItems(sourceLines)) {
    if (item.marker === "-") hasDash = true;
    else if (item.marker === "*") hasStar = true;
    else if (item.marker === "+") hasPlus = true;
  }

  // 确定源文件的主导标记。
  // 只使用 - → 规范化 * 为 -
  // 只使用 + → 规范化 * 为 +
  // 使用 * 或混合标记 → 不处理（避免误改用户有意使用的 *）
  let preferredMarker: string | null = null;
  if (hasDash && !hasStar && !hasPlus) {
    preferredMarker = "-";
  } else if (hasPlus && !hasStar && !hasDash) {
    preferredMarker = "+";
  }

  if (preferredMarker === null) return result;

  const resultLines = splitMarkdownLines(result);
  const resultListLineIndexes = getUnorderedListLineIndexes(resultLines);
  const normalized = resultLines.map((line, lineIndex) => {
    if (!resultListLineIndexes.has(lineIndex)) return line;
    const match = line.text.match(UNORDERED_LIST_LINE_PATTERN);
    if (match && match[2] !== preferredMarker) {
      return {
        ...line,
        text: `${match[1]}${preferredMarker}${match[3]}${match[4]}`,
      };
    }
    return line;
  });

  return normalized.map((line) => `${line.text}${line.ending}`).join("");
}

interface MarkdownLineBlock {
  end: number;
  start: number;
}

function collectMarkdownLineBlocks(
  lines: MarkdownLine[],
  matches: (text: string) => boolean,
): MarkdownLineBlock[] {
  const blocks: MarkdownLineBlock[] = [];
  let start: number | null = null;

  for (let index = 0; index <= lines.length; index += 1) {
    const matched = index < lines.length && matches(lines[index].text);
    if (matched) {
      start ??= index;
      continue;
    }
    if (start !== null) {
      blocks.push({ end: index, start });
      start = null;
    }
  }

  return blocks;
}

function normalizeSerializedQuoteLineContent(content: string): string {
  // BlockNote 会把同一引用块的换行导出为硬换行，并在下一行多补一个空格。
  const withoutHardBreak = content.endsWith("\\")
    ? content.slice(0, -1)
    : content;
  return withoutHardBreak.replace(/^ /u, "");
}

function restoreQuoteSourceFormatting(source: string, markdown: string) {
  const sourceLines = splitMarkdownLines(source);
  const resultLines = splitMarkdownLines(markdown);
  const sourceBlocks = collectMarkdownLineBlocks(sourceLines, (text) =>
    /^\s*> ?/u.test(text),
  );
  const resultBlocks = collectMarkdownLineBlocks(resultLines, (text) =>
    /^\s*> ?/u.test(text),
  );

  if (sourceBlocks.length !== resultBlocks.length) return markdown;

  for (let index = 0; index < sourceBlocks.length; index += 1) {
    const sourceBlock = sourceBlocks[index];
    const resultBlock = resultBlocks[index];
    if (
      sourceBlock.end - sourceBlock.start !==
      resultBlock.end - resultBlock.start
    ) {
      continue;
    }

    const nextLines = resultLines.slice(resultBlock.start, resultBlock.end);
    const canRestore = nextLines.every((line, offset) => {
      return (
        /^\s*> ?/u.test(line.text) &&
        /^\s*> ?/u.test(sourceLines[sourceBlock.start + offset].text)
      );
    });
    if (!canRestore) continue;

    for (let offset = 0; offset < nextLines.length; offset += 1) {
      const sourceLine = sourceLines[sourceBlock.start + offset];
      const resultLine = nextLines[offset];
      const sourceMatch = sourceLine.text.match(/^(\s*> ?)/u);
      const resultMatch = resultLine.text.match(/^\s*> ?(.*)$/u);
      if (!sourceMatch || !resultMatch) continue;
      resultLines[resultBlock.start + offset] = {
        ending: sourceLine.ending,
        text: `${sourceMatch[1]}${normalizeSerializedQuoteLineContent(resultMatch[1])}`,
      };
    }
  }

  return resultLines.map((line) => `${line.text}${line.ending}`).join("");
}

function isMarkdownTableSeparatorRow(row: MarkdownTableRow): boolean {
  return row.cells.every((cell) => /^:?-{3,}:?$/u.test(cell.trim()));
}

function restoreTableSourceFormatting(source: string, markdown: string) {
  const sourceLines = splitMarkdownLines(source);
  const resultLines = splitMarkdownLines(markdown);
  const sourceBlocks = collectMarkdownLineBlocks(sourceLines, (text) =>
    SERIALIZED_TABLE_ROW_PATTERN.test(text),
  );
  const resultBlocks = collectMarkdownLineBlocks(resultLines, (text) =>
    SERIALIZED_TABLE_ROW_PATTERN.test(text),
  );

  if (sourceBlocks.length !== resultBlocks.length) return markdown;

  for (let index = 0; index < sourceBlocks.length; index += 1) {
    const sourceBlock = sourceBlocks[index];
    const resultBlock = resultBlocks[index];
    const originalLines = sourceLines.slice(sourceBlock.start, sourceBlock.end);
    const sourceRows = originalLines.map((line) =>
      splitMarkdownTableRow(line.text),
    );
    const resultRows = resultLines
      .slice(resultBlock.start, resultBlock.end)
      .map((line) => splitMarkdownTableRow(line.text));
    // 只新增一行时以相邻数据行的留白为模板，避免把导出器按列宽补的十几个空格写入文件。
    if (
      resultRows.length === sourceRows.length + 1 &&
      sourceRows.length >= 3 &&
      sourceRows[1] &&
      isMarkdownTableSeparatorRow(sourceRows[1])
    ) {
      const matches = (original: number, current: number) =>
        sourceRows[original]?.cells.every(
          (cell, column) =>
            cell.trim() === resultRows[current]?.cells[column]?.trim(),
        );
      let at = 2;
      while (at < sourceRows.length && matches(at, at)) at++;
      if (
        sourceRows.every(
          (_row, rowIndex) => rowIndex < at || matches(rowIndex, rowIndex + 1),
        )
      ) {
        const neighbor = at > 2 ? at - 1 : at;
        sourceRows.splice(at, 0, sourceRows[neighbor]);
        originalLines.splice(at, 0, {
          text: "",
          ending: originalLines[neighbor].ending || originalLines[1].ending,
        });
        if (at === originalLines.length - 1 && !originalLines[at - 1].ending) {
          originalLines[at - 1] = {
            ...originalLines[at - 1],
            ending: originalLines[1].ending,
          };
          originalLines[at].ending = "";
        }
      }
    }
    if (
      sourceRows.length !== resultRows.length ||
      sourceRows.some((row) => row === null) ||
      resultRows.some((row) => row === null) ||
      sourceRows.some(
        (row, rowIndex) =>
          row && row.cells.length !== resultRows[rowIndex]?.cells.length,
      )
    ) {
      continue;
    }

    for (let rowIndex = 0; rowIndex < sourceRows.length; rowIndex += 1) {
      const sourceRow = sourceRows[rowIndex];
      const resultRow = resultRows[rowIndex];
      if (!sourceRow || !resultRow) continue;
      const sourceLine = originalLines[rowIndex];
      const cells = isMarkdownTableSeparatorRow(sourceRow)
        ? sourceRow.cells.map((cell, cellIndex) => {
            const editedCell = resultRow.cells[cellIndex];
            const alignment = (value: string) =>
              value.trim().endsWith(":")
                ? value.trim().startsWith(":")
                  ? "center"
                  : "right"
                : "left";
            if (alignment(cell) === alignment(editedCell)) return cell;
            // 保留原有空格，但对齐冒号属于用户编辑，不能被格式恢复覆盖。
            return preserveTableCellSpacing(cell, editedCell);
          })
        : resultRow.cells.map((cell, cellIndex) =>
            preserveTableCellSpacing(sourceRow.cells[cellIndex], cell),
          );
      resultLines[resultBlock.start + rowIndex] = {
        ending: sourceLine.ending,
        text: `${sourceRow.prefix}${cells.join("|")}${sourceRow.suffix}`,
      };
    }
  }

  return resultLines.map((line) => `${line.text}${line.ending}`).join("");
}

function restoreStableSourceFormatting(source: string, markdown: string) {
  return restoreQuoteSourceFormatting(
    source,
    restoreTableSourceFormatting(source, markdown),
  );
}

interface MarkdownBlankBoundary {
  nextContentIndex: number;
  previousContentIndex: number;
  start: number;
  count: number;
}

interface MarkdownBlankBoundaryMap {
  boundaries: Map<string, MarkdownBlankBoundary>;
  contentCount: number;
}

function getMarkdownLineShape(text: string): string {
  const trimmed = text.trimStart();
  if (/^#{1,6}(?:\s|$)/u.test(trimmed)) return "heading";
  if (/^(?:[-+*])\s+/u.test(trimmed)) return "unordered-list";
  if (/^\d+[.)]\s+/u.test(trimmed)) return "ordered-list";
  if (/^> ?/u.test(trimmed)) return "quote";
  if (/^(?:```+|~~~+)/u.test(trimmed)) return "fence";
  if (/^\|.*\|$/u.test(trimmed)) return "table";
  return "text";
}

function collectMarkdownBlankBoundaries(
  lines: MarkdownLine[],
): MarkdownBlankBoundaryMap {
  const fenceState = getMarkdownFenceState(lines);
  const boundaries = new Map<string, MarkdownBlankBoundary>();
  let previousContentIndex = -1;
  let contentOrdinal = 0;

  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].text.trim() === "") continue;

    if (previousContentIndex >= 0) {
      const previousOrdinal = contentOrdinal - 1;
      const key = `${previousOrdinal}:${contentOrdinal}`;
      if (!fenceState[previousContentIndex] && !fenceState[index]) {
        boundaries.set(key, {
          nextContentIndex: index,
          previousContentIndex,
          start: previousContentIndex + 1,
          count: index - previousContentIndex - 1,
        });
      }
    }

    previousContentIndex = index;
    contentOrdinal += 1;
  }

  return { boundaries, contentCount: contentOrdinal };
}

function removeExcessCanonicalBlankLines(
  canonicalMarkdown: string,
  markdown: string,
): string {
  const resultLines = splitMarkdownLines(markdown);
  const canonicalLines = splitMarkdownLines(canonicalMarkdown);
  const resultBoundaries = collectMarkdownBlankBoundaries(resultLines);
  const canonicalBoundaries = collectMarkdownBlankBoundaries(canonicalLines);
  if (resultBoundaries.contentCount !== canonicalBoundaries.contentCount) {
    return markdown;
  }

  const removedLineIndexes = new Set<number>();
  for (const [key, resultBoundary] of resultBoundaries.boundaries) {
    const canonicalBoundary = canonicalBoundaries.boundaries.get(key);
    if (!canonicalBoundary) continue;

    const resultPrevious = resultLines[resultBoundary.previousContentIndex];
    const resultNext = resultLines[resultBoundary.nextContentIndex];
    const canonicalPrevious =
      canonicalLines[canonicalBoundary.previousContentIndex];
    const canonicalNext = canonicalLines[canonicalBoundary.nextContentIndex];
    if (
      !resultPrevious ||
      !resultNext ||
      !canonicalPrevious ||
      !canonicalNext ||
      getMarkdownLineShape(resultPrevious.text) !==
        getMarkdownLineShape(canonicalPrevious.text) ||
      getMarkdownLineShape(resultNext.text) !==
        getMarkdownLineShape(canonicalNext.text)
    ) {
      continue;
    }

    // 顶层同级项目之间的空行决定松散列表语义，不属于导出器多插入的段落间隔。
    const rootItem = /^(?:[-+*]|\d+[.)])[ \t]+/u;
    if (rootItem.test(resultPrevious.text) && rootItem.test(resultNext.text))
      continue;
    const excessLineCount = resultBoundary.count - canonicalBoundary.count;
    if (excessLineCount <= 0) continue;

    // 只压缩超过富文本序列化基线的空行，源码原有的规范间距和行尾格式继续保留。
    for (let offset = 0; offset < excessLineCount; offset += 1) {
      removedLineIndexes.add(resultBoundary.start + offset);
    }
  }

  if (removedLineIndexes.size === 0) return markdown;
  return resultLines
    .filter((_line, index) => !removedLineIndexes.has(index))
    .map((line) => `${line.text}${line.ending}`)
    .join("");
}

function getMarkdownSemanticSignature(
  markdown: string,
  ignoreInlineMetadata = false,
): string {
  const tokens = listMarkdownParser.parse(markdown, {});
  const summarize = (items: typeof tokens): unknown[] => {
    const result: unknown[][] = [];
    for (const [index, token] of items.entries()) {
      if (ignoreInlineMetadata && token.type === "image") continue;
      // 缩进代码与导出器生成的纯文本围栏等价，语义校验通过时保留原始缩进。
      if (token.type === "code_block") {
        result.push([
          "fence",
          token.tag,
          token.nesting,
          token.attrs,
          "text",
          token.content,
        ]);
        continue;
      }
      const content =
        token.type === "text" && items[index - 1]?.type === "hardbreak"
          ? token.content.replace(/^[ \t]/u, "")
          : token.content;
      const previous = result.at(-1);
      // 删除解析器未建模的图片后合并相邻文本，仍严格比较正文和块结构。
      if (
        ignoreInlineMetadata &&
        token.type === "text" &&
        previous?.[0] === "text"
      ) {
        previous[5] = `${previous[5]}${content}`;
        continue;
      }
      result.push([
        ["softbreak", "hardbreak"].includes(token.type)
          ? "linebreak"
          : token.type,
        token.tag,
        token.nesting,
        ignoreInlineMetadata && token.type === "link_open"
          ? (token.attrs?.filter(([name]) => name !== "title") ?? null)
          : (token.type === "th_open" || token.type === "td_open") &&
              token.attrGet("style") === "text-align:left"
            ? null
            : token.attrs,
        token.type === "fence" ? normalizeFencedCodeInfo(token.info) : "",
        token.children ? summarize(token.children) : content,
      ]);
    }
    return result;
  };
  return JSON.stringify(summarize(tokens));
}

function restoreUnchangedInlineSourceMetadata(
  source: string,
  baseline: string,
  edited: string,
): string {
  if (!/!\[|\]\([^\n)]*[ \t]+["']/u.test(source)) return edited;
  const readRegions = (markdown: string) => {
    const lines = splitMarkdownLines(markdown);
    const offsets = [0];
    for (const line of lines)
      offsets.push(offsets.at(-1)! + line.text.length + line.ending.length);
    return listMarkdownParser
      .parse(markdown, {})
      .filter((token) => token.level === 0 && token.map)
      .map((token) => {
        const start = offsets[token.map![0]];
        const end = offsets[token.map![1]];
        const text = markdown.slice(start, end);
        return {
          start,
          end,
          text,
          signature: getMarkdownSemanticSignature(text, true),
        };
      });
  };
  const sourceRegions = readRegions(source);
  const indexRegions = (regions: ReturnType<typeof readRegions>) => {
    const index = new Map<string, (typeof regions)[number] | null>();
    for (const region of regions)
      index.set(region.signature, index.has(region.signature) ? null : region);
    return index;
  };
  const sourceIndex = indexRegions(sourceRegions);
  const baselineIndex = indexRegions(readRegions(baseline));
  const editedIndex = indexRegions(readRegions(edited));
  const replacements: MarkdownEdit[] = [];
  for (const region of sourceRegions) {
    if (getMarkdownSemanticSignature(region.text) === region.signature)
      continue;
    // 仅恢复可唯一定位且正文没有改动的区块；用户删除或改写区块时不复活旧内容。
    const match = editedIndex.get(region.signature);
    const original = baselineIndex.get(region.signature);
    if (
      !sourceIndex.get(region.signature) ||
      !original ||
      !match ||
      // 忽略图片的签名只能用于定位；换图和改名即使没有改变正文也属于真实编辑。
      getMarkdownSemanticSignature(original.text) !==
        getMarkdownSemanticSignature(match.text)
    )
      continue;
    replacements.push({
      start: match.start,
      end: match.end,
      replacement: region.text,
    });
  }
  let result = edited;
  for (const replacement of replacements.toSorted(
    (left, right) => right.start - left.start,
  )) {
    result =
      result.slice(0, replacement.start) +
      replacement.replacement +
      result.slice(replacement.end);
  }
  return result;
}

// 用行序列对齐导出前后的正文。空行仅作分隔，重复的正文仍各自对应原始位置。
function matchMarkdownLines(before: string[], after: string[]) {
  const mapping = new Map<number, number>();
  const changes = diffArrays(before, after, SOURCE_PRESERVATION_DIFF_OPTIONS);
  let left = 0;
  let right = 0;
  for (const change of changes ?? []) {
    if (!change.added && !change.removed) {
      for (let i = 0; i < change.count; i++) mapping.set(left + i, right + i);
    }
    if (!change.added) left += change.count;
    if (!change.removed) right += change.count;
  }
  return mapping;
}

// BlockNote 的行内模型没有图片节点。记录被解析器省略的源码及其在可见正文中的边界。
function projectInlineSource(text: string) {
  const missing: Array<{ offset: number; value: string }> = [];
  let plain = "";
  let cursor = 0;
  for (const match of text.matchAll(
    /!\[(?:\\.|[^[\]\\])*\]\((?:\\.|[^()\\]|\([^()]*\))*\)|\\([!*_#~+\-[\]>])/gu,
  )) {
    plain += text.slice(cursor, match.index);
    missing.push({ offset: plain.length, value: match[1] ? "\\" : match[0] });
    plain += match[1] ?? "";
    cursor = match.index + match[0].length;
  }
  return { plain: plain + text.slice(cursor), missing };
}

function joinMarkdownLines(rows: MarkdownLine[]) {
  return rows.map((line) => line.text + line.ending).join("");
}

function restoreInlineSource(
  source: string,
  baseline: string,
  edited: string,
): [string, string] {
  if (!/!\[|\\[!*_#~+\-[\]>]/u.test(source)) return [baseline, edited];
  const lines = splitMarkdownLines(source);
  const fenced = getMarkdownFenceState(lines);
  const originals = lines.filter((line) => line.text.trim());
  const projections = lines.flatMap((line, index) => {
    if (!line.text.trim()) return [];
    if (fenced[index]) return [{ plain: line.text, missing: [] }];
    return [projectInlineSource(line.text)];
  });
  const baselineLines = splitMarkdownLines(baseline);
  const originalBlocks = baselineLines.filter((line) => line.text.trim());
  const before = originalBlocks.map((line) => line.text);
  const result = splitMarkdownLines(edited);
  const after = result.filter((line) => line.text.trim());
  const sourceToBaseline = matchMarkdownLines(
    projections.map((row) => row.plain),
    before,
  );
  const baselineToResult = matchMarkdownLines(
    before,
    after.map((line) => line.text),
  );
  const unchangedTargets = new Set(baselineToResult.values());
  // 仅还原在解析时丢掉的语法；用户真正改写、删除或移动的行不按文本全局替换。
  for (const [index, baselineIndex] of sourceToBaseline) {
    const { plain, missing } = projections[index];
    if (!missing.length) continue;
    originalBlocks[baselineIndex].text = originals[index].text;
    const target = baselineToResult.get(baselineIndex);
    if (target !== undefined) {
      after[target].text = originals[index].text;
      continue;
    }
    // 同段输入时仅映射仍有相邻文字的图片位置，整段删除或跨段替换不复活旧图片。
    if (
      before.length !== after.length ||
      unchangedTargets.has(baselineIndex) ||
      !missing.some((item) => item.value.startsWith("!["))
    )
      continue;
    const row = after[baselineIndex];
    const map = createSourceBoundaryMap(plain, row.text);
    if (!map) continue;
    for (const { offset, value } of missing.toReversed()) {
      if (!value.startsWith("![")) continue;
      const start = map.left[offset];
      const end = map.right[offset];
      const leftSurvives = offset > 0 && map.right[offset - 1] < start;
      const rightSurvives = offset < plain.length && map.left[offset + 1] > end;
      if (!leftSurvives && !rightSurvives) continue;
      const insertAt = leftSurvives ? start : end;
      row.text = row.text.slice(0, insertAt) + value + row.text.slice(insertAt);
    }
  }
  return [joinMarkdownLines(baselineLines), joinMarkdownLines(result)];
}

export function preserveMarkdownSource(
  source: string,
  baseline: string,
  edited: string,
): string {
  const { header, body } = splitMarkdownHeader(source);
  const patched =
    baseline !== edited ? patchMarkdownLines(body, baseline, edited) : null;
  const result = patched ?? preserveMarkdownBody(body, baseline, edited);
  // 仅含文件头且末尾没有换行时，新增正文仍须从下一行起写。
  const separator =
    header.length > 1 && result && !/[\r\n]$/u.test(header)
      ? (header.match(/\r\n?|\n/u)?.[0] ?? "\n")
      : "";
  return header + separator + result;
}

function preserveMarkdownBody(
  source: string,
  baseline: string,
  edited: string,
): string {
  if (baseline !== edited) {
    // 先为语义校验还原字面量，否则有损导出的标题、列表等会被误认为用户意图。
    [baseline, edited] = restoreInlineSource(source, baseline, edited);
  }
  const repairedTableBoundarySource =
    repairSerializedTableBoundarySource(source, baseline) ?? source;
  const repairedJoinedListSource = repairJoinedUnorderedListSource(
    repairedTableBoundarySource,
    baseline,
  );
  const repairedListMarkerSource =
    repairedJoinedListSource ??
    repairMarkdownSourceBeforeParse(repairedTableBoundarySource);
  const preservationSource = repairedListMarkerSource;
  const finalizeMarkdown = (markdown: string) => {
    const repaired = repairMarkdownSourceAfterPreserve(
      preservationSource,
      markdown,
      edited,
    );
    const candidate = restoreUnchangedInlineSourceMetadata(
      preservationSource,
      baseline,
      normalizeExcessiveTrailingBlankLines(
        restoreStableSourceFormatting(
          preservationSource,
          removeExcessCanonicalBlankLines(edited, repaired),
        ),
      ),
    );
    // 保留源码排版只能改变写法，不能改变内容或块结构；不一致时以富文本导出为准。
    if (
      baseline !== edited &&
      candidate !== edited &&
      getMarkdownSemanticSignature(candidate) !==
        getMarkdownSemanticSignature(edited) &&
      !(
        getMarkdownSemanticSignature(preservationSource, true) ===
          getMarkdownSemanticSignature(baseline, true) &&
        getMarkdownSemanticSignature(candidate, true) ===
          getMarkdownSemanticSignature(edited, true)
      )
    ) {
      return preserveSourceEnding(source, edited);
    }
    return candidate;
  };

  // 空白文件没有可供差异映射的源码边界，直接采用编辑器结果可避免换行被映射成空格或空段落。
  if (!preservationSource.trim()) {
    return repairMarkdownSourceAfterPreserve("", edited, edited);
  }

  if (baseline === edited) return finalizeMarkdown(preservationSource);

  // 大文档跳过列表重排和跨块移动的多次 splitMarkdownLines 扫描，
  // 直接走字符级或行级的保留路径，避免不必要的 O(n) 开销。
  const isLargeDocument =
    preservationSource.length > LARGE_DOC_LIST_PRESERVE_LIMIT;

  if (!isLargeDocument) {
    const changedListStructure = preserveChangedUnorderedListStructure(
      preservationSource,
      baseline,
      edited,
    );
    if (changedListStructure !== null) {
      return finalizeMarkdown(changedListStructure);
    }

    const reorderedListSource = preserveReorderedUnorderedLists(
      preservationSource,
      baseline,
      edited,
    );
    if (reorderedListSource !== null) {
      return finalizeMarkdown(reorderedListSource);
    }

    const movedListSource = preserveMovedUnorderedListItemsAcrossBlocks(
      preservationSource,
      baseline,
      edited,
    );
    if (movedListSource !== null) return finalizeMarkdown(movedListSource);
  }

  const preserveWithoutCharacterDiff = () =>
    finalizeMarkdown(
      preserveLargeDocumentListMarkers(preservationSource, edited),
    );
  if (
    source.length + baseline.length + edited.length >
    SOURCE_PRESERVATION_DIFF_CHAR_LIMIT
  ) {
    // 大文档避免字符级 diff 阻塞输入；保留行级列表标记和文件结尾，正文采用编辑器序列化结果。
    return preserveWithoutCharacterDiff();
  }

  // 文档长度不能代表差异计算量；大段替换超过预算时采用完整导出，避免阻塞输入。
  const editedChanges = diffChars(
    baseline,
    edited,
    SOURCE_PRESERVATION_DIFF_OPTIONS,
  );
  if (!editedChanges) return preserveWithoutCharacterDiff();
  const boundaryMap = createSourceBoundaryMap(baseline, preservationSource);
  if (!boundaryMap) return preserveWithoutCharacterDiff();
  const changes = separateMisplacedTerminalLineEnding(
    baseline,
    edited,
    editedChanges,
  );
  // 整篇替换时，基线末尾换行可能被字符 diff 错配到新内容中间，不能让源码保留逻辑吞掉真实换行。
  if (
    !changes.some(
      (change) => !change.added && !change.removed && /\S/u.test(change.value),
    )
  ) {
    return finalizeMarkdown(edited);
  }
  const edits = collectMarkdownEdits(changes);
  const mappedEdits = edits.map((edit) => {
    const oldText = baseline.slice(edit.start, edit.end);
    let start = chooseSourceBoundary(
      baseline,
      preservationSource,
      boundaryMap,
      edit.start,
    );
    let end = chooseSourceBoundary(
      baseline,
      preservationSource,
      boundaryMap,
      edit.end,
    );
    const exactStart = locateExactChangedText(
      preservationSource,
      oldText,
      start,
    );

    if (exactStart !== null) {
      start = exactStart;
      end = exactStart + oldText.length;
    }

    return { ...edit, start, end };
  });
  for (let index = 1; index < mappedEdits.length; index += 1) {
    if (mappedEdits[index - 1].end > mappedEdits[index].start) {
      return finalizeMarkdown(edited);
    }
  }

  let result = preservationSource;
  for (const edit of mappedEdits.toReversed()) {
    // 映射异常时回退到编辑器结果，避免生成内容错位或重复。
    if (edit.start < 0 || edit.end < edit.start || edit.end > result.length) {
      return finalizeMarkdown(edited);
    }
    result =
      result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  }

  return finalizeMarkdown(result);
}

export function ensureEditableBlocks<TBlock>(
  blocks: TBlock[],
  createBlankBlock: () => TBlock,
): TBlock[] {
  return blocks.length > 0 ? blocks : [createBlankBlock()];
}

function hasUrlProtocol(url: string) {
  return /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(url);
}

function normalizeLocalPath(path: string) {
  const normalized = path.replace(/\\/g, "/");
  const prefix = normalized.match(/^[A-Za-z]:/)?.[0] ?? "";
  const isAbsolute = normalized.startsWith("/") || Boolean(prefix);
  const parts = normalized.split("/");
  const result: string[] = [];

  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (result.length > 0 && result[result.length - 1] !== "..") {
        result.pop();
      } else if (!isAbsolute) {
        result.push(part);
      }
      continue;
    }
    result.push(part);
  }

  const joined = result.join("/");
  if (prefix) return joined;
  return isAbsolute ? `/${joined}` : joined;
}

function getLocalDirname(path: string) {
  const normalized = path.replace(/\\/g, "/");
  const slashIndex = normalized.lastIndexOf("/");
  if (slashIndex < 0) return "";
  if (slashIndex === 0) return "/";
  return normalized.slice(0, slashIndex);
}

function joinLocalPath(baseDir: string, relativePath: string) {
  if (!baseDir) return normalizeLocalPath(relativePath);
  return normalizeLocalPath(`${baseDir.replace(/\/$/u, "")}/${relativePath}`);
}

function toFileUrl(path: string) {
  const normalized = normalizeLocalPath(path);
  const encodedPath = normalized
    .split("/")
    .map((part) => encodeURIComponent(part).replace(/^([A-Za-z])%3A$/u, "$1:"))
    .join("/");

  if (/^[A-Za-z]:/u.test(normalized)) {
    return `file:///${encodedPath}`;
  }

  return `file://${encodedPath}`;
}

export function resolveEditorImageUrl(
  url: string,
  markdownFilePath: string | null,
): string {
  const trimmedUrl = url.trim();
  if (!trimmedUrl) return url;
  if (hasUrlProtocol(trimmedUrl) || trimmedUrl.startsWith("//")) {
    return url;
  }

  if (trimmedUrl.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(trimmedUrl)) {
    return toFileUrl(trimmedUrl);
  }

  if (!markdownFilePath) return url;

  return toFileUrl(
    joinLocalPath(getLocalDirname(markdownFilePath), trimmedUrl),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function getInlineText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((item) => {
      if (!isRecord(item)) return "";
      if (typeof item.text === "string") return item.text;
      return getInlineText(item.content);
    })
    .join("");
}

const BARE_HTTP_URL_PATTERN = /https?:\/\/[^\s<>]+/giu;
const TRAILING_URL_PUNCTUATION_PATTERN = /[.,;:!?"'，。！？；：]+$/u;

function countCharacter(value: string, character: string): number {
  let count = 0;
  for (const current of value) {
    if (current === character) count += 1;
  }
  return count;
}

function trimBareUrlEnd(value: string): string {
  let trimmed = value;
  let changed = true;

  while (changed) {
    changed = false;
    const punctuationTrimmed = trimmed.replace(
      TRAILING_URL_PUNCTUATION_PATTERN,
      "",
    );
    if (punctuationTrimmed !== trimmed) {
      trimmed = punctuationTrimmed;
      changed = true;
    }

    for (const [opening, closing] of [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
    ] as const) {
      while (
        trimmed.endsWith(closing) &&
        countCharacter(trimmed, closing) > countCharacter(trimmed, opening)
      ) {
        trimmed = trimmed.slice(0, -1);
        changed = true;
      }
    }
  }

  return trimmed;
}

function linkifyBareUrlTextNode(
  node: Record<string, unknown>,
): Record<string, unknown>[] {
  const text = node.text;
  if (node.type !== "text" || typeof text !== "string") return [node];
  if (isRecord(node.styles) && node.styles.code === true) return [node];

  const matches = [...text.matchAll(BARE_HTTP_URL_PATTERN)];
  if (matches.length === 0) return [node];

  const content: Record<string, unknown>[] = [];
  let textOffset = 0;

  for (const match of matches) {
    const matchOffset = match.index;
    const url = trimBareUrlEnd(match[0]);
    if (matchOffset === undefined || !url) continue;

    if (matchOffset > textOffset) {
      content.push({
        ...node,
        text: text.slice(textOffset, matchOffset),
      });
    }

    const linkedText = {
      ...node,
      text: url,
    };
    content.push({
      type: "link",
      href: url,
      content: [linkedText],
    });
    textOffset = matchOffset + url.length;
  }

  if (content.length === 0) return [node];
  if (textOffset < text.length) {
    content.push({
      ...node,
      text: text.slice(textOffset),
    });
  }

  return content;
}

function linkifyBareUrlsInBlock<TBlock>(block: TBlock): TBlock {
  if (!isRecord(block) || block.type === "codeBlock") return block;

  let nextBlock: Record<string, unknown> = block;
  const isPlainMarkdownImage =
    block.type === "paragraph" &&
    getMarkdownImageFromPlainText(block.content) !== null;
  if (Array.isArray(block.content) && !isPlainMarkdownImage) {
    const content = block.content.flatMap((item) => {
      if (!isRecord(item) || item.type === "link") return [item];
      return linkifyBareUrlTextNode(item);
    });
    nextBlock = {
      ...nextBlock,
      content,
    };
  }

  if (Array.isArray(block.children)) {
    nextBlock = {
      ...nextBlock,
      children: block.children.map(linkifyBareUrlsInBlock),
    };
  }

  return nextBlock as TBlock;
}

function containsInlineCode(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.some(
      (item) =>
        isRecord(item) &&
        ((isRecord(item.styles) && item.styles.code === true) ||
          (item.type === "link" && containsInlineCode(item.content))),
    )
  );
}

function getMarkdownImageFromPlainText(content: unknown) {
  const text = getInlineText(content).trim();
  const match = text.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/u);
  if (!match) return null;

  return {
    name: match[1],
    url: match[2],
  };
}

function getMarkdownImageFromLinkContent(content: unknown) {
  if (!Array.isArray(content) || content.length !== 2) return null;

  const [prefix, link] = content;
  if (!isRecord(prefix) || prefix.type !== "text" || prefix.text !== "!") {
    return null;
  }
  if (
    !isRecord(link) ||
    link.type !== "link" ||
    typeof link.href !== "string"
  ) {
    return null;
  }

  return {
    name: getInlineText(link.content),
    url: link.href,
  };
}

function createImageBlockFromParagraph<TBlock>(
  block: Record<string, unknown>,
  image: { name: string; url: string },
): TBlock {
  const nextBlock: Record<string, unknown> = {
    type: "image",
    props: {
      ...(isRecord(block.props) ? block.props : {}),
      name: image.name,
      url: image.url,
    },
  };

  if (Array.isArray(block.children)) {
    nextBlock.children = block.children;
  }

  return nextBlock as TBlock;
}

function promoteMarkdownImageParagraph<TBlock>(block: TBlock): TBlock {
  if (!isRecord(block) || block.type !== "paragraph") return block;
  // 行内代码中的图片语法属于示例，不能按普通段落兜底提升为图片块。
  if (containsInlineCode(block.content)) return block;

  const image =
    getMarkdownImageFromLinkContent(block.content) ??
    getMarkdownImageFromPlainText(block.content);
  if (!image) return block;

  return createImageBlockFromParagraph(block, image);
}

function promoteMarkdownImageBlocks<TBlock>(blocks: TBlock[]): TBlock[] {
  return blocks.map((block) => {
    const promotedBlock = promoteMarkdownImageParagraph(block);
    if (!isRecord(promotedBlock) || !Array.isArray(promotedBlock.children)) {
      return promotedBlock;
    }

    return {
      ...promotedBlock,
      children: promoteMarkdownImageBlocks(promotedBlock.children as TBlock[]),
    } as TBlock;
  });
}

function restoreStandaloneHardBreakParagraphs<TBlock>(blocks: TBlock[]) {
  return blocks.map((block) => {
    if (!isRecord(block)) return block;

    let restoredBlock: Record<string, unknown> = block;
    if (
      block.type === "paragraph" &&
      !containsInlineCode(block.content) &&
      /^\s*<br\s*\/?>\s*$/iu.test(getInlineText(block.content))
    ) {
      restoredBlock = {
        ...restoredBlock,
        content: [{ type: "text", text: "\n", styles: {} }],
      };
    }

    if (Array.isArray(restoredBlock.children)) {
      restoredBlock = {
        ...restoredBlock,
        children: restoreStandaloneHardBreakParagraphs(restoredBlock.children),
      };
    }

    return restoredBlock as TBlock;
  });
}

const QUOTE_LINE_PATTERN = /^> ?/u;
const QUOTE_BLANK_LINE_PATTERN = /^>\s*$/u;
const QUOTE_LIST_LINE_PATTERN = /^>\s*[-+*]\s+/u;

function getMarkdownBlockType(block: unknown): string | null {
  if (!isRecord(block) || typeof block.type !== "string") return null;
  return block.type;
}

function collectCodeBlockContents(blocks: unknown[]): string[] {
  const contents: string[] = [];

  const visit = (block: unknown) => {
    if (!isRecord(block)) return;
    if (getMarkdownBlockType(block) === "codeBlock") {
      contents.push(getInlineText(block.content));
    }
    if (Array.isArray(block.children)) {
      block.children.forEach(visit);
    }
  };

  blocks.forEach(visit);
  return contents;
}

function normalizeSerializedCodeBlockContent<TBlock>(
  markdown: string,
  blocks: TBlock[],
): string {
  const codeBlockContents = collectCodeBlockContents(blocks);
  if (codeBlockContents.length === 0) return markdown;

  const lines = splitMarkdownLines(markdown);
  let codeBlockIndex = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const openingMatch = lines[index].text.match(FENCED_CODE_OPENING_PATTERN);
    if (!openingMatch) continue;

    const openingFence = openingMatch[2];
    let closingIndex = index + 1;
    while (
      closingIndex < lines.length &&
      !getClosingFenceMatch(lines[closingIndex].text, openingFence)
    ) {
      closingIndex += 1;
    }
    if (closingIndex >= lines.length) break;

    const expectedContent = codeBlockContents[codeBlockIndex];
    codeBlockIndex += 1;
    if (expectedContent === undefined) break;

    const expectedLines = expectedContent.replace(/\r\n?/g, "\n").split("\n");
    const serializedLines = lines.slice(index + 1, closingIndex);
    if (expectedLines.length === serializedLines.length) {
      const replacements: Array<{ index: number; text: string }> = [];
      let matchesContent = true;

      for (let offset = 0; offset < expectedLines.length; offset += 1) {
        const expectedLine = expectedLines[offset];
        const serializedLine = serializedLines[offset].text;
        const indentedExpectedLine = `${openingMatch[1]}${expectedLine}`;

        if (
          serializedLine === expectedLine ||
          serializedLine === indentedExpectedLine
        ) {
          continue;
        }
        if (serializedLine === `${expectedLine}\\`) {
          replacements.push({ index: index + 1 + offset, text: expectedLine });
          continue;
        }
        if (serializedLine === `${indentedExpectedLine}\\`) {
          replacements.push({
            index: index + 1 + offset,
            text: indentedExpectedLine,
          });
          continue;
        }

        matchesContent = false;
        break;
      }

      if (matchesContent) {
        // 仅清理序列化器相对真实代码内容额外追加的反斜杠，用户源码中的反斜杠保持不变。
        for (const replacement of replacements) {
          lines[replacement.index].text = replacement.text;
        }
      }
    }

    index = closingIndex;
  }

  return lines.map((line) => `${line.text}${line.ending}`).join("");
}

// BlockNote 会将引用内的列表行折叠为普通引用文本，解析前临时展开后再恢复子块关系。
function normalizeQuoteListsForParser(markdown: string): {
  descriptors: QuoteListDescriptor[];
  markdown: string;
} {
  const lines = markdown.split("\n");
  const descriptors: QuoteListDescriptor[] = [];
  let quoteOrdinal = 0;
  let index = 0;

  while (index < lines.length) {
    if (!QUOTE_LINE_PATTERN.test(lines[index])) {
      index += 1;
      continue;
    }

    const quoteStart = index;
    let quoteEnd = index;
    while (
      quoteEnd < lines.length &&
      QUOTE_LINE_PATTERN.test(lines[quoteEnd])
    ) {
      quoteEnd += 1;
    }
    quoteOrdinal += 1;

    let listStart = quoteStart;
    while (
      listStart < quoteEnd &&
      !QUOTE_LIST_LINE_PATTERN.test(lines[listStart])
    ) {
      listStart += 1;
    }
    if (listStart === quoteEnd) {
      index = quoteEnd;
      continue;
    }

    let listEnd = listStart;
    while (listEnd < quoteEnd && QUOTE_LIST_LINE_PATTERN.test(lines[listEnd])) {
      listEnd += 1;
    }
    if (listEnd !== quoteEnd) {
      index = quoteEnd;
      continue;
    }

    let replacementStart = listStart;
    while (
      replacementStart > quoteStart &&
      QUOTE_BLANK_LINE_PATTERN.test(lines[replacementStart - 1])
    ) {
      replacementStart -= 1;
    }
    const listLines = lines
      .slice(listStart, listEnd)
      .map((line) => line.replace(/^> ?/u, ""));
    const quotePrefix = replacementStart === quoteStart ? [">"] : [];

    lines.splice(
      replacementStart,
      listEnd - replacementStart,
      ...quotePrefix,
      "",
      ...listLines,
    );
    const listIndents = listLines.map(
      (line) => line.match(/^([ \t]*)[-+*][ \t]+/u)?.[1].length ?? 0,
    );
    const rootIndent = Math.min(...listIndents);
    const itemCount = listIndents.filter(
      (indent) => indent === rootIndent,
    ).length;
    // 描述符按顶层列表块计数，嵌套列表行会由解析器保留在父列表项 children 中。
    descriptors.push({ itemCount, quoteOrdinal });
    index = replacementStart + quotePrefix.length + listLines.length + 1;
  }

  return { descriptors, markdown: lines.join("\n") };
}

function restoreQuoteListChildren<TBlock>(
  blocks: TBlock[],
  descriptors: QuoteListDescriptor[],
): TBlock[] {
  const restoredBlocks = [...blocks];

  for (const descriptor of descriptors) {
    let quoteCount = 0;
    const quoteIndex = restoredBlocks.findIndex((block) => {
      if (getMarkdownBlockType(block) !== "quote") return false;
      quoteCount += 1;
      return quoteCount === descriptor.quoteOrdinal;
    });
    if (quoteIndex === -1) continue;

    const listBlocks = restoredBlocks.slice(
      quoteIndex + 1,
      quoteIndex + 1 + descriptor.itemCount,
    );
    if (
      listBlocks.length !== descriptor.itemCount ||
      !listBlocks.every(
        (block) => getMarkdownBlockType(block) === "bulletListItem",
      )
    ) {
      continue;
    }

    const quote = restoredBlocks[quoteIndex];
    if (!isRecord(quote)) continue;
    const children = Array.isArray(quote.children) ? quote.children : [];
    restoredBlocks.splice(quoteIndex, descriptor.itemCount + 1, {
      ...quote,
      children: [...children, ...listBlocks],
    } as TBlock);
  }

  return restoredBlocks;
}

function getQuoteListChildren<TBlock>(block: TBlock): TBlock[] | null {
  if (!isRecord(block) || block.type !== "quote") return null;
  if (!Array.isArray(block.children) || block.children.length === 0)
    return null;
  return block.children as TBlock[];
}

const CONTIGUOUS_LIST_ITEM_TYPES = new Set([
  "bulletListItem",
  "checkListItem",
  "numberedListItem",
  "toggleListItem",
]);

type MarkdownListKind = "ordered" | "unordered";

function getMarkdownListKind(block: unknown): MarkdownListKind | null {
  const type = getMarkdownBlockType(block);
  if (type === "numberedListItem") return "ordered";
  return type !== null &&
    type !== "numberedListItem" &&
    CONTIGUOUS_LIST_ITEM_TYPES.has(type)
    ? "unordered"
    : null;
}

function isSameListRun(first: unknown, second: unknown): boolean {
  const firstKind = getMarkdownListKind(first);
  return firstKind !== null && firstKind === getMarkdownListKind(second);
}

function getNumberedListStart(block: unknown): number {
  if (!isRecord(block) || !isRecord(block.props)) return 1;
  const start = block.props.start;
  return typeof start === "number" && Number.isFinite(start) ? start : 1;
}

function withNumberedListStart<TBlock>(block: TBlock, start: number): TBlock {
  if (!isRecord(block)) return block;
  const props = isRecord(block.props) ? block.props : {};
  return { ...block, props: { ...props, start } } as TBlock;
}

function hasNonEmptyBlockProp(block: Record<string, unknown>, key: string) {
  if (!isRecord(block.props)) return false;
  const value = block.props[key];
  return typeof value === "string" && Boolean(value.trim());
}

function hasStableSerializationBoundary(block: unknown): boolean {
  if (!isRecord(block)) return false;
  const type = getMarkdownBlockType(block);
  return (
    (type === "paragraph" && Boolean(getInlineText(block.content).trim())) ||
    type === "heading" ||
    type === "quote" ||
    type === "codeBlock" ||
    type === "divider" ||
    type === "table" ||
    (["audio", "image", "video"].includes(type ?? "") &&
      hasNonEmptyBlockProp(block, "url")) ||
    (type === "file" &&
      (hasNonEmptyBlockProp(block, "url") ||
        hasNonEmptyBlockProp(block, "name"))) ||
    (type !== null && CONTIGUOUS_LIST_ITEM_TYPES.has(type))
  );
}

interface MarkdownSerializationBatch<TBlock> {
  blocks: TBlock[];
  separator: "" | "\n" | "\n\n";
}

function isCompactParagraphBlock<TBlock>(block: TBlock): boolean {
  const text = isRecord(block) ? getInlineText(block.content) : "";
  const containsMarkup = /<\/?[A-Za-z][A-Za-z0-9-]*/u.test(text);
  const containsBracedSource = text.includes("{") && text.includes("}");
  return (
    isRecord(block) &&
    getMarkdownBlockType(block) === "paragraph" &&
    Array.isArray(block.content) &&
    !containsMarkup &&
    !containsBracedSource &&
    Boolean(text.trim())
  );
}

function hasAdjacentCompactParagraphs<TBlock>(blocks: TBlock[]): boolean {
  return blocks.some(
    (block, index) =>
      isCompactParagraphBlock(block) &&
      isCompactParagraphBlock(blocks[index + 1]),
  );
}

function normalizeSerializedPlainParagraphBreaks(markdown: string): string {
  // 富文本段内换行对应 Markdown 硬换行；只移除导出器附加的缩进，保留换行语义。
  return markdown.replace(/\\\n[ \t]?/gu, "\\\n");
}

function stripBlockChildren<TBlock>(block: TBlock): TBlock {
  if (!isRecord(block) || !Array.isArray(block.children)) return block;

  const blockWithoutChildren = { ...block };
  delete blockWithoutChildren.children;
  return blockWithoutChildren as TBlock;
}

function getBlockChildren<TBlock>(block: TBlock): TBlock[] {
  if (!isRecord(block) || !Array.isArray(block.children)) return [];
  return block.children as TBlock[];
}

function hasNestedBlockSerializationRisk<TBlock>(block: TBlock): boolean {
  // 表格必须单独导出，才能按对应块恢复列对齐，避免误改代码围栏中的表格示例。
  if (getMarkdownBlockType(block) === "table" || getQuoteListChildren(block))
    return true;
  // 默认整批导出会把 0 当作缺省值；按序号逐项导出这一组。
  if (
    getMarkdownListKind(block) === "ordered" &&
    getNumberedListStart(block) === 0
  )
    return true;
  if (
    getMarkdownListKind(block) &&
    isRecord(block) &&
    getInlineText(block.content).includes("\n")
  )
    return true;
  const children = getBlockChildren(block);
  return (
    children.length > 0 &&
    (children.some((child) => getMarkdownListKind(child) === null) ||
      children.some(hasNestedBlockSerializationRisk))
  );
}

function restoreSerializedTableAlignment(
  markdown: string,
  block: unknown,
): string {
  if (!isRecord(block) || block.type !== "table" || !isRecord(block.content))
    return markdown;
  const rows = block.content.rows;
  if (
    !Array.isArray(rows) ||
    !isRecord(rows[0]) ||
    !Array.isArray(rows[0].cells)
  )
    return markdown;
  const alignments = rows[0].cells.flatMap((cell: unknown) => {
    const props = isRecord(cell) && isRecord(cell.props) ? cell.props : {};
    const span =
      typeof props.colspan === "number" ? Math.max(1, props.colspan) : 1;
    return Array.from({ length: span }, () => props.textAlignment);
  });
  let restored = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (restored || !SERIALIZED_TABLE_SEPARATOR_PATTERN.test(line))
        return line;
      restored = true;
      let column = 0;
      return line.replace(/:?-{3,}:?/gu, (separator) => {
        const alignment = alignments[column++];
        const width = Math.max(3, separator.length);
        if (alignment === "center")
          return `:${"-".repeat(Math.max(3, width - 2))}:`;
        if (alignment === "right")
          return `${"-".repeat(Math.max(3, width - 1))}:`;
        return "-".repeat(width);
      });
    })
    .join("\n");
}

function indentNestedMarkdown(markdown: string, width = 2): string {
  return markdown
    .split("\n")
    .map((line) => (line ? `${" ".repeat(width)}${line}` : line))
    .join("\n");
}

function getNestedBlockSeparator<TBlock>(
  previous: TBlock | undefined,
  current: TBlock,
): "" | "\n" | "\n\n" {
  if (!previous) return "";
  // 只有连续列表项可以共用单换行；子段落必须保留块边界，避免被合并为软换行。
  return isSameListRun(previous, current) ? "\n" : "\n\n";
}

async function serializeBlockTree<TBlock>(
  serializer: MarkdownSerializer<TBlock>,
  block: TBlock,
  numberedListStart?: number,
): Promise<string> {
  const richHTML = await serializeRichMarkdownHTML(serializer, block);
  if (richHTML) return richHTML;
  if (getMarkdownBlockType(block) === "quote" && getQuoteListChildren(block)) {
    return (await serializeQuoteListBlocks(serializer, [block])).trimEnd();
  }
  const children = getBlockChildren(block);
  const blockWithoutChildren = stripBlockChildren(block);
  const serializedBlock =
    numberedListStart === undefined
      ? blockWithoutChildren
      : withNumberedListStart(blockWithoutChildren, numberedListStart);
  const rawBlockMarkdown = restoreSerializedTableAlignment(
    await serializer.blocksToMarkdownLossy([serializedBlock]),
    serializedBlock,
  ).replace(/^\d+\.(?=\s|$)/u, (marker) =>
    numberedListStart === 0 ? "0." : marker,
  );
  const indentWidth =
    getMarkdownListKind(block) === "ordered"
      ? String(numberedListStart ?? getNumberedListStart(block)).length + 2
      : 2;
  const blockMarkdown = (
    isCompactParagraphBlock(blockWithoutChildren)
      ? normalizeSerializedPlainParagraphBreaks(rawBlockMarkdown)
      : getMarkdownListKind(block)
        ? // 列表内硬换行需要完整的续行缩进，不能保留导出器附加的单个空格。
          rawBlockMarkdown.replace(
            /\\\n[ \t]?/gu,
            `\\\n${" ".repeat(indentWidth)}`,
          )
        : rawBlockMarkdown
  ).trimEnd();

  if (children.length === 0) return blockMarkdown;

  const childrenMarkdown = await serializeBlockSequence(serializer, children);
  const nestedMarkdown = indentNestedMarkdown(
    childrenMarkdown.trimEnd(),
    indentWidth,
  );
  const emptyParagraphContainer =
    getMarkdownListKind(block) &&
    isRecord(block) &&
    getInlineText(block.content) === "" &&
    getMarkdownBlockType(children[0]) === "paragraph";
  // Markdown 无法区分空列表正文与首个子段落，用不可见注释明确保留空父项的边界。
  const headMarkdown = emptyParagraphContainer
    ? `${blockMarkdown} ${EMPTY_LIST_ITEM_CONTAINER_MARKER}`
    : blockMarkdown;
  const first = children[0];
  const continuation =
    getMarkdownListKind(block) === "unordered" &&
    isCompactParagraphBlock(first) &&
    isRecord(first) &&
    !(isRecord(first.props) && first.props.listParagraph);
  // 非 1 起始的子列表不能直接打断 Markdown 段落，必须先留出空行。
  const nestedStart =
    getMarkdownListKind(first) === "ordered" &&
    getNumberedListStart(first) !== 1;
  const separator =
    emptyParagraphContainer || nestedStart
      ? "\n\n"
      : continuation
        ? "\n"
        : getNestedBlockSeparator(block, first);
  return `${headMarkdown}${separator}${nestedMarkdown}`;
}

async function serializeBlockTreeSequence<TBlock>(
  serializer: MarkdownSerializer<TBlock>,
  blocks: TBlock[],
): Promise<string> {
  const chunks: string[] = [];
  let previousBlock: TBlock | undefined;
  let numberedListIndex = 0;

  for (const block of blocks) {
    const listKind = getMarkdownListKind(block);
    const continuesNumberedList =
      listKind === "ordered" &&
      previousBlock !== undefined &&
      isSameListRun(previousBlock, block);
    if (listKind === "ordered") {
      numberedListIndex = continuesNumberedList
        ? numberedListIndex + 1
        : getNumberedListStart(block);
    } else {
      numberedListIndex = 0;
    }

    const chunk = await serializeBlockTree(
      serializer,
      block,
      listKind === "ordered" ? numberedListIndex : undefined,
    );
    if (chunk) {
      const separator = getNestedBlockSeparator(previousBlock, block);
      chunks.push(`${separator}${chunk}`);
    }
    previousBlock = block;
  }

  return `${chunks.join("")}\n`;
}

async function serializeBlockSequence<TBlock>(
  serializer: MarkdownSerializer<TBlock>,
  blocks: TBlock[],
): Promise<string> {
  if (blocks.some(hasNestedBlockSerializationRisk)) {
    return serializeBlockTreeSequence(serializer, blocks);
  }

  const hasPlainParagraphBreaks = blocks.some(
    (block) =>
      isCompactParagraphBlock(block) &&
      getInlineText(isRecord(block) ? block.content : undefined).includes("\n"),
  );
  if (!hasAdjacentCompactParagraphs(blocks) && !hasPlainParagraphBreaks) {
    return serializer.blocksToMarkdownLossy(blocks);
  }

  const chunks: string[] = [];
  let index = 0;
  while (index < blocks.length) {
    const isParagraph = isCompactParagraphBlock(blocks[index]);
    const startIndex = index;
    while (
      index < blocks.length &&
      isCompactParagraphBlock(blocks[index]) === isParagraph
    ) {
      index += 1;
    }

    const chunk = await serializer.blocksToMarkdownLossy(
      blocks.slice(startIndex, index),
    );
    // 独立段落之间必须保留空行；单换行在 Markdown 中会把两个段落合并。
    chunks.push(
      isParagraph
        ? normalizeSerializedPlainParagraphBreaks(chunk).trimEnd()
        : chunk.trimEnd(),
    );
  }

  return `${chunks.join("\n\n")}\n`;
}

async function serializeBlockBatches<TBlock>(
  serializer: MarkdownSerializer<TBlock>,
  blocks: TBlock[],
): Promise<string> {
  if (blocks.length <= MARKDOWN_SERIALIZATION_BATCH_SIZE) {
    return serializeBlockSequence(serializer, blocks);
  }

  const batches: MarkdownSerializationBatch<TBlock>[] = [];
  let batch: TBlock[] = [];
  let batchSeparator: MarkdownSerializationBatch<TBlock>["separator"] = "";
  let previousDocumentBlock: TBlock | undefined;
  let numberedListIndex = 0;
  for (const block of blocks) {
    const previous = batch.at(-1);
    const listKind = getMarkdownListKind(block);
    const continuesList = isSameListRun(previousDocumentBlock, block);
    if (listKind === "ordered") {
      numberedListIndex = continuesList
        ? numberedListIndex + 1
        : getNumberedListStart(block);
    } else {
      numberedListIndex = 0;
    }
    // 普通块只在稳定的 Markdown 边界切分；列表可在同一列表内续接，避免超长列表重新形成单个长任务。
    const canSplitAtBoundary =
      continuesList ||
      (hasStableSerializationBoundary(previous) &&
        hasStableSerializationBoundary(block));
    if (
      batch.length >= MARKDOWN_SERIALIZATION_BATCH_SIZE &&
      canSplitAtBoundary
    ) {
      batches.push({ blocks: batch, separator: batchSeparator });
      batch = [];
      batchSeparator = continuesList ? "\n" : "\n\n";
    }
    batch.push(
      batch.length === 0 && continuesList && listKind === "ordered"
        ? withNumberedListStart(block, numberedListIndex)
        : block,
    );
    previousDocumentBlock = block;
  }
  if (batch.length > 0) {
    batches.push({ blocks: batch, separator: batchSeparator });
  }

  let serialized = "";
  let isFirstBatch = true;
  for (const currentBatch of batches) {
    // BlockNote 的导出包含同步 HTML DOM 构建；批次间主动让出事件循环，避免模式切换后形成单个长任务。
    if (!isFirstBatch) await yieldToMain();
    const markdown = await serializeBlockSequence(
      serializer,
      currentBatch.blocks,
    );
    serialized += `${currentBatch.separator}${markdown.trimEnd()}`;
    isFirstBatch = false;
  }
  return `${serialized}\n`;
}

// BlockNote 序列化非列表父块时会提升其子块，需要手动补回标准引用列表前缀。
async function serializeQuoteListBlocks<TBlock>(
  serializer: MarkdownSerializer<TBlock>,
  blocks: TBlock[],
): Promise<string> {
  if (serializer.blocksToFullHTML && blocks.some(needsRichMarkdownHTML)) {
    return serializeBlockTreeSequence(serializer, blocks);
  }
  if (!blocks.some((block) => getQuoteListChildren(block))) {
    return serializeBlockBatches(serializer, blocks);
  }

  const chunks: string[] = [];
  let pendingBlocks: TBlock[] = [];
  const flushPendingBlocks = async () => {
    if (pendingBlocks.length === 0) return;
    const markdown = await serializeBlockBatches(serializer, pendingBlocks);
    chunks.push(markdown.trimEnd());
    pendingBlocks = [];
  };

  for (const block of blocks) {
    const children = getQuoteListChildren(block);
    if (!children) {
      pendingBlocks.push(block);
      continue;
    }

    await flushPendingBlocks();
    const quote = block as MarkdownTreeBlock;
    const quoteMarkdown = await serializer.blocksToMarkdownLossy([
      { ...quote, children: [] } as TBlock,
    ]);
    const listMarkdown = await serializeQuoteListBlocks(serializer, children);
    // 引用的子块也可能是代码。只规范化解析器识别出的列表项，保留 diff 等代码中的行首符号。
    const itemLines = new Set(
      listMarkdownParser
        .parse(listMarkdown, {})
        .filter((token) => token.type === "list_item_open")
        .map((token) => token.map?.[0]),
    );
    const quotedList = listMarkdown
      .trimEnd()
      .split("\n")
      .map((line, index) => {
        if (!line) return ">";
        if (!itemLines.has(index)) return `> ${line}`;
        const normalizedLine = line.replace(/^([ \t]*)[-+*]([ \t]+)/u, "$1-$2");
        return `> ${normalizedLine}`;
      })
      .join("\n");
    const quoteContent = isRecord(block) ? getInlineText(block.content) : "";

    // 空父引用仅承担子块容器职责，源码不输出额外的 `>` 占位行。
    chunks.push(
      quoteContent.trim()
        ? `${quoteMarkdown.trimEnd()}\n>\n${quotedList}`
        : quotedList,
    );
  }

  await flushPendingBlocks();
  return `${chunks.join("\n\n")}\n`;
}

const listMarkdownParser = new MarkdownIt({ html: false });
// 软换行对应列表的段落续行，硬换行保留在当前正文中；HTML 分隔符不进入持久化源码。
listMarkdownParser.renderer.rules.softbreak = (
  _tokens,
  _index,
  _options,
  env: { paragraphSoftBreak?: boolean },
) =>
  env.paragraphSoftBreak ? " " : "<span data-keep-notes-soft-break></span>";
listMarkdownParser.renderer.rules.hardbreak = () => "<br>";

async function parseMarkdownWithStructuredLists<TBlock>(
  parser: MarkdownParser<TBlock>,
  markdown: string,
): Promise<TBlock[]> {
  if (
    !parser.tryParseHTMLToBlocks ||
    (!/^\s*(?:[-+*]|\d+[.)])(?:[ \t]|$)/mu.test(markdown) &&
      !/^(?: {4}| {0,3}\t)/mu.test(markdown) &&
      !/(?:\\| {2,})\n/u.test(markdown) &&
      !(markdown.includes("![") && markdown.includes("|")))
  ) {
    return parser.tryParseMarkdownToBlocks(markdown);
  }
  const parseHTML = parser.tryParseHTMLToBlocks.bind(parser);
  const tokens = listMarkdownParser.parse(markdown, {});
  const lines = markdown.split("\n");
  const output: TBlock[] = [];
  let cursor = 0;
  // 逐个解析 li 的正文与子块，避开依赖把子列表后的段落提升为新 li 的转换。
  const parseList = async (list: Element): Promise<TBlock[]> => {
    const result: TBlock[] = [];
    const ordered = list.tagName === "OL";
    const start = Number(list.getAttribute("start") ?? 1);
    for (const item of Array.from(list.children)) {
      if (item.tagName !== "LI") continue;
      const head = document.createElement("p");
      let childrenStarted = false;
      const children: TBlock[] = [];
      for (const node of Array.from(item.childNodes)) {
        if (
          node.nodeType === 3 &&
          !node.textContent?.trim() &&
          (childrenStarted ||
            !head.hasChildNodes() ||
            node.textContent?.includes("\n"))
        )
          continue;
        if (
          node instanceof Element &&
          (node.tagName === "UL" || node.tagName === "OL")
        ) {
          childrenStarted = true;
          children.push(...(await parseList(node)));
        } else if (
          node instanceof HTMLElement &&
          node.tagName === "BLOCKQUOTE" &&
          node.dataset.quoteIndex !== undefined
        ) {
          childrenStarted = true;
          const [quoteStart, quoteEnd] =
            tokens[Number(node.dataset.quoteIndex)].map!;
          const inner = lines
            .slice(quoteStart, quoteEnd)
            .map((line) =>
              line.replace(/^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)*> ?/u, ""),
            )
            .join("\n");
          const quote = await parseStructuredQuote(parser, inner);
          if (quote) children.push(quote);
        } else if (
          node instanceof Element &&
          node.tagName === "P" &&
          !head.hasChildNodes() &&
          !childrenStarted
        ) {
          head.innerHTML = node.innerHTML;
        } else if (
          (node instanceof Element &&
            (childrenStarted ||
              (node.tagName !== "P" &&
                ![
                  "A",
                  "STRONG",
                  "EM",
                  "CODE",
                  "S",
                  "IMG",
                  "BR",
                  "SPAN",
                ].includes(node.tagName)))) ||
          (node instanceof Element && node.tagName === "P")
        ) {
          childrenStarted = true;
          if (node instanceof Element && node.tagName === "PRE") {
            // Markdown 渲染器添加的末尾换行属于围栏边界，不能进入真实代码正文。
            const code = node.querySelector("code");
            if (code)
              code.textContent = code.textContent?.replace(/\n$/u, "") ?? "";
          }
          const parsed = await parseHTML((node as Element).outerHTML);
          for (const child of parsed) {
            if (
              node instanceof Element &&
              node.tagName === "P" &&
              isRecord(child) &&
              child.type === "paragraph"
            ) {
              const props = isRecord(child.props) ? child.props : {};
              children.push({
                ...child,
                props: { ...props, listParagraph: true },
              });
            } else children.push(child);
          }
        } else {
          const inline = node.cloneNode(true);
          // 紧凑列表的 HTML 会在 li 正文后输出分隔换行，该换行不属于用户文本。
          if (inline.nodeType === 3)
            inline.textContent = inline.textContent?.replace(/\n$/u, "") ?? "";
          head.append(inline);
        }
      }
      const task =
        !ordered && head.firstChild?.nodeType === 3
          ? head.firstChild.textContent?.match(/^\[([ xX])\](?:\s+|$)/u)
          : null;
      if (task && head.firstChild)
        head.firstChild.textContent = head.firstChild.textContent!.slice(
          task[0].length,
        );
      const headBlocks: TBlock[] = [];
      if (head.textContent !== EMPTY_LIST_ITEM_CONTAINER_MARKER) {
        const range = document.createRange();
        range.setStart(head, 0);
        const appendParagraph = async () => {
          const paragraph = document.createElement("p");
          paragraph.append(range.cloneContents());
          headBlocks.push(...(await parseHTML(paragraph.outerHTML)));
        };
        // 按软换行拆出子段落，同时保留跨行的粗体、链接等行内结构；硬换行仍是同一正文的 br。
        for (const softBreak of Array.from(
          head.querySelectorAll("[data-keep-notes-soft-break]"),
        )) {
          range.setEndBefore(softBreak);
          await appendParagraph();
          range.setStartAfter(softBreak);
        }
        range.setEnd(head, head.childNodes.length);
        await appendParagraph();
      }
      const first: unknown = headBlocks[0] ?? {
        type: "paragraph",
        content: [],
      };
      if (!isRecord(first)) continue;
      const inlineHead = first.type === "paragraph";
      const props = isRecord(first.props) ? first.props : {};
      result.push({
        ...(inlineHead ? first : { content: [] }),
        type: ordered
          ? "numberedListItem"
          : task
            ? "checkListItem"
            : "bulletListItem",
        props: {
          ...props,
          ...(ordered && result.length === 0 ? { start } : {}),
          ...(task ? { checked: task[1].toLowerCase() === "x" } : {}),
        },
        children: [
          ...(inlineHead ? headBlocks.slice(1) : headBlocks),
          ...children,
        ],
      } as TBlock);
    }
    return result;
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type === "table_open" && token.level === 0 && token.map) {
      let end = index + 1;
      while (end < tokens.length && tokens[end].level !== 0) end++;
      const table = tokens.slice(index, end + 1);
      if (
        !table.some((entry) =>
          entry.children?.some((part) => part.type === "image"),
        )
      )
        continue;
      const [from, to] = token.map;
      const preceding = lines.slice(cursor, from).join("\n");
      if (preceding.trim())
        output.push(...(await parser.tryParseMarkdownToBlocks(preceding)));

      // 普通单元格允许显式换行。只开放经过转义的 br，行内代码及其他标签继续显示原文。
      for (const entry of table) {
        for (const part of entry.children ?? []) {
          if (part.type !== "text" || !/<br\s*\/?>/iu.test(part.content))
            continue;
          part.type = "html_inline";
          part.content = listMarkdownParser.utils
            .escapeHtml(part.content)
            .replace(/&lt;br\s*\/?&gt;/giu, "<br>");
        }
      }
      // 块级图片不能放进单元格。仅转换语法树已确认的图片，行内代码里的图片示例保持原样。
      const template = document.createElement("template");
      template.innerHTML = listMarkdownParser.renderer.render(
        table,
        listMarkdownParser.options,
        {},
      );
      for (const image of template.content.querySelectorAll("img")) {
        const inline = document.createElement("span");
        inline.dataset.inlineContentType = "inlineImage";
        inline.dataset.url = image.getAttribute("src") ?? "";
        inline.dataset.alt = image.alt;
        inline.dataset.title = image.title;
        image.replaceWith(inline);
      }
      output.push(...(await parseHTML(template.innerHTML)));
      cursor = to;
      index = end;
      continue;
    }
    if (token.level === 0 && token.type === "code_block" && token.map) {
      const [from, to] = token.map;
      const preceding = lines.slice(cursor, from).join("\n");
      if (preceding.trim())
        output.push(...(await parser.tryParseMarkdownToBlocks(preceding)));
      // 仅转换 Markdown 解析器确认的顶层缩进代码，嵌套列表和围栏中的缩进仍归父块。
      const content = listMarkdownParser.utils.escapeHtml(
        token.content.replace(/\n$/u, ""),
      );
      output.push(
        ...(await parseHTML(
          `<pre><code data-language="text">${content}</code></pre>`,
        )),
      );
      cursor = to;
      continue;
    }
    if (
      token.level === 0 &&
      token.type === "paragraph_open" &&
      token.map &&
      tokens[index + 1]?.children?.some((child) => child.type === "hardbreak")
    ) {
      const [from, to] = token.map;
      const preceding = lines.slice(cursor, from).join("\n");
      if (preceding.trim())
        output.push(...(await parser.tryParseMarkdownToBlocks(preceding)));
      // 直接解析 br，避开依赖在硬换行后的文本节点中额外插入空格。
      const html = listMarkdownParser.renderer.render(
        tokens.slice(index, index + 3),
        listMarkdownParser.options,
        { paragraphSoftBreak: true },
      );
      output.push(...(await parseHTML(html)));
      cursor = to;
      index += 2;
      continue;
    }
    if (
      token.level !== 0 ||
      !["ordered_list_open", "bullet_list_open"].includes(token.type) ||
      !token.map
    )
      continue;
    let endIndex = index + 1;
    while (endIndex < tokens.length && tokens[endIndex].level !== 0) endIndex++;
    const subtree = tokens.slice(index, endIndex + 1);
    const hasOrderedList = subtree.some(
      (part) => part.type === "ordered_list_open",
    );
    const needsStructuredParsing = subtree.some(
      (part, offset) =>
        (part.type === "paragraph_open" && !part.hidden) ||
        (part.type === "list_item_open" &&
          subtree[offset + 1]?.type === "list_item_close") ||
        (part.type === "inline" && /^\[([ xX])\]$/u.test(part.content)) ||
        (part.type === "inline" &&
          part.children?.some((child) => child.type === "hardbreak")) ||
        ["fence", "code_block", "blockquote_open"].includes(part.type) ||
        (hasOrderedList &&
          part.level > 0 &&
          ["ordered_list_open", "bullet_list_open"].includes(part.type)),
    );
    if (!needsStructuredParsing) continue;
    const [from, to] = token.map;
    const preceding = lines.slice(cursor, from).join("\n");
    if (preceding.trim())
      output.push(...(await parser.tryParseMarkdownToBlocks(preceding)));
    const container = document.createElement("div");
    // 保留引用对应的源码范围，不能把嵌入的子列表按一段 HTML 文本展开。
    for (const [offset, part] of subtree.entries()) {
      if (part.type === "blockquote_open" && part.map)
        part.attrSet("data-quote-index", String(index + offset));
    }
    container.innerHTML = listMarkdownParser.renderer.render(
      subtree,
      listMarkdownParser.options,
      {},
    );
    for (const list of Array.from(container.children))
      output.push(...(await parseList(list)));
    cursor = to;
    index = endIndex;
  }
  if (cursor === 0) return parser.tryParseMarkdownToBlocks(markdown);
  const trailing = lines.slice(cursor).join("\n");
  if (trailing.trim())
    output.push(...(await parser.tryParseMarkdownToBlocks(trailing)));
  return output;
}

async function parseStructuredQuote<TBlock>(
  parser: MarkdownParser<TBlock>,
  inner: string,
): Promise<TBlock | undefined> {
  const children = await parseMarkdownBody(parser, inner);
  const [container] = await parser.tryParseMarkdownToBlocks(
    "> keep-notes-quote-container\n",
  );
  if (isRecord(container)) {
    const first = children[0];
    const hasLead = isRecord(first) && first.type === "paragraph";
    return {
      ...container,
      content: hasLead ? first.content : [],
      children: hasLead ? children.slice(1) : children,
    } as TBlock;
  }
  return undefined;
}

async function parseMarkdownWithStructuredQuotes<TBlock>(
  parser: MarkdownParser<TBlock>,
  markdown: string,
): Promise<TBlock[]> {
  if (!parser.tryParseHTMLToBlocks || !/^ {0,3}>/mu.test(markdown)) {
    return parseMarkdownWithStructuredLists(parser, markdown);
  }
  const quotes = listMarkdownParser
    .parse(markdown, {})
    .filter(
      (token) =>
        token.type === "blockquote_open" && token.level === 0 && token.map,
    );
  if (!quotes.length) return parseMarkdownWithStructuredLists(parser, markdown);
  const lines = markdown.split("\n");
  const blocks: TBlock[] = [];
  let cursor = 0;
  for (const token of quotes) {
    const [start, end] = token.map!;
    if (start > cursor)
      blocks.push(
        ...(await parseMarkdownWithStructuredLists(
          parser,
          lines.slice(cursor, start).join("\n"),
        )),
      );
    // 引用只剥离当前层的前缀，内部再按完整 Markdown 解析，保留任意子块和嵌套引用。
    const inner = lines
      .slice(start, end)
      .map((line) => line.replace(/^ {0,3}> ?/u, ""))
      .join("\n");
    const quote = await parseStructuredQuote(parser, inner);
    if (quote) blocks.push(quote);
    cursor = end;
  }
  if (cursor < lines.length && lines.slice(cursor).join("\n").trim())
    blocks.push(
      ...(await parseMarkdownWithStructuredLists(
        parser,
        lines.slice(cursor).join("\n"),
      )),
    );
  return blocks;
}

async function parseLargeMarkdownInBatches<TBlock>(
  parser: MarkdownParser<TBlock>,
  markdown: string,
): Promise<TBlock[]> {
  if (
    markdown.length < LARGE_MARKDOWN_PARSE_THRESHOLD ||
    /^ {0,3}\[[^\]\n]+\]:[ \t]*\S/mu.test(markdown)
  ) {
    return parseMarkdownWithStructuredQuotes(parser, markdown);
  }

  // 只在 Markdown 解析器确认的顶层块边界切分，避免围栏、引用和列表内部的伪边界破坏结构。
  const tokens = listMarkdownParser.parse(markdown, {});
  const lineOffsets = [0];
  for (let index = 0; index < markdown.length; index += 1) {
    if (markdown[index] === "\n") lineOffsets.push(index + 1);
  }
  const boundaries = [0];
  let batchStart = 0;
  for (const token of tokens) {
    if (token.level !== 0 || !token.map || token.type.endsWith("_close"))
      continue;
    const offset = lineOffsets[token.map[0]];
    if (
      offset - batchStart < MARKDOWN_PARSE_BATCH_LENGTH ||
      markdown.length - offset < MARKDOWN_PARSE_BATCH_LENGTH
    )
      continue;
    boundaries.push(offset);
    batchStart = offset;
  }
  if (boundaries.length === 1)
    return parseMarkdownWithStructuredQuotes(parser, markdown);

  const blocks: TBlock[] = [];
  for (let index = 0; index < boundaries.length; index += 1) {
    if (index > 0) await yieldToMain();
    const chunk = markdown.slice(
      boundaries[index],
      boundaries[index + 1] ?? markdown.length,
    );
    blocks.push(...(await parseMarkdownWithStructuredQuotes(parser, chunk)));
  }
  return blocks;
}

export async function parseMarkdown<TBlock>(
  parser: MarkdownParser<TBlock>,
  markdown: string,
): Promise<TBlock[]> {
  return parseMarkdownBody(parser, splitMarkdownHeader(markdown).body);
}

function normalizeOptionalTableEdges(markdown: string): string {
  if (!/\\\|[ \t]*$/mu.test(markdown)) return markdown;
  const lines = splitMarkdownLines(markdown);
  for (const token of listMarkdownParser.parse(markdown, {})) {
    if (token.type !== "table_open" || !token.map || token.level !== 0)
      continue;
    for (let index = token.map[0]; index < token.map[1]; index++) {
      const line = lines[index];
      // 依赖把末尾的转义竖线误判为边框。只修改有效表格的解析副本，写回仍用原行。
      if (
        /\\\|[ \t]*$/u.test(line.text) &&
        !splitMarkdownTableRow(line.text)?.suffix
      )
        line.text += " |";
    }
  }
  return joinMarkdownLines(lines);
}

async function parseMarkdownBody<TBlock>(
  parser: MarkdownParser<TBlock>,
  markdown: string,
): Promise<TBlock[]> {
  const richBlocks = await parseRichMarkdownHTML(parser, markdown, (source) =>
    parseMarkdownBody(parser, source),
  );
  if (richBlocks) return richBlocks;
  // 仅规范化传给 BlockNote 的解析副本；原始源码仍用于编辑、比较和保存。
  const repairedMarkdown = repairMarkdownSourceBeforeParse(markdown);
  const protectedMarkup = protectMarkupForParser(
    normalizeOptionalTableEdges(repairedMarkdown),
  );
  const parseInput = protectedMarkup.markdown
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  const normalized = parser.tryParseHTMLToBlocks
    ? { markdown: parseInput, descriptors: [] }
    : normalizeQuoteListsForParser(parseInput);
  const blocks = await parseLargeMarkdownInBatches(parser, normalized.markdown);
  // BlockNote 0.51 的 Markdown 解析器不再识别裸 URL；在恢复受保护源码前补回链接节点。
  const linkedBlocks = blocks.map(linkifyBareUrlsInBlock);
  const restoredBlocks =
    protectedMarkup.replacements.size === 0
      ? linkedBlocks
      : restoreProtectedMarkup(
          linkedBlocks,
          protectedMarkup.continuationMarker,
          protectedMarkup.replacements,
        );
  // 图片节点保留 Markdown 原始 URL，展示层通过 resolveFileUrl 加载资源，避免把 Base64 写回源码。
  const normalizedBlocks = restoreStandaloneHardBreakParagraphs(
    restoreQuoteListChildren(restoredBlocks, normalized.descriptors),
  );
  const promoted = promoteMarkdownImageBlocks(normalizedBlocks);
  const decoded = protectedMarkup.literalReplacements.size
    ? restoreProtectedMarkup(
        promoted,
        protectedMarkup.continuationMarker,
        protectedMarkup.literalReplacements,
      )
    : promoted;
  return markLiteralBackticks(decoded) as TBlock[];
}

function markLiteralBackticks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(markLiteralBackticks);
  if (!isRecord(value)) return value;
  if (value.type === "codeBlock") return value;
  if (
    value.type === "text" &&
    typeof value.text === "string" &&
    value.text.includes("`") &&
    isRecord(value.styles) &&
    !value.styles.code
  ) {
    // Markdown 解析已区分代码和字面文本；为字面反引号保存内部标记，并在导出时恢复转义。
    return { ...value, styles: { ...value.styles, literalBacktick: true } };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      markLiteralBackticks(item),
    ]),
  );
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const STANDALONE_HARD_BREAK_SERIALIZATION_MARKER =
  "KEEP_NOTES_STANDALONE_HARD_BREAK_7B24E0F7";

function trimInlineContentEnd(content: unknown[], length: number): unknown[] {
  const trimmed = [...content];
  for (let index = trimmed.length - 1; index >= 0 && length > 0; index -= 1) {
    const item = trimmed[index];
    if (!isRecord(item)) break;
    if (typeof item.text === "string") {
      const removed = Math.min(length, item.text.length);
      const text = item.text.slice(0, item.text.length - removed);
      length -= removed;
      if (text) trimmed[index] = { ...item, text };
      else trimmed.splice(index, 1);
    } else if (item.type === "link" && Array.isArray(item.content)) {
      const removed = Math.min(length, getInlineText(item.content).length);
      const children = trimInlineContentEnd(item.content, removed);
      length -= removed;
      if (children.length) trimmed[index] = { ...item, content: children };
      else trimmed.splice(index, 1);
    } else break;
  }
  return trimmed;
}

function prepareMarkdownBlocks<TBlock>(blocks: TBlock[]): TBlock[] {
  return blocks.map((block) => {
    // 富文本 HTML 可完整保存末尾换行，无须按标准 Markdown 的限制裁剪内容。
    if (!isRecord(block) || needsRichMarkdownHTML(block)) return block;

    let markedBlock: Record<string, unknown> = block;
    if (block.type === "codeBlock") {
      // BlockNote 会把代码自身的最后一个换行当成围栏分隔符。只在导出副本中补足这个边界。
      const text = getInlineText(block.content);
      if (text.endsWith("\n")) {
        markedBlock = {
          ...block,
          content: [{ type: "text", text: text + "\n", styles: {} }],
        };
      }
    } else if (
      block.type === "paragraph" &&
      getInlineText(block.content) === "\n"
    ) {
      // BlockNote 会丢弃仅含硬换行的段落，先用稳定标记参与序列化，稍后恢复为显式 HTML 换行。
      markedBlock = {
        ...markedBlock,
        content: [
          {
            type: "text",
            text: STANDALONE_HARD_BREAK_SERIALIZATION_MARKER,
            styles: {},
          },
        ],
      };
    } else if (Array.isArray(block.content)) {
      const text = getInlineText(block.content);
      const trailingBreaks = text.match(/\n[\n\t \u00a0]*$/u);
      if (trailingBreaks && text.trim()) {
        // 块末尾的硬换行没有后续正文，导出后会成为字面反斜杠；只清理序列化副本，
        // 保留段内换行、独立空行、真实反斜杠以及代码块的原始空白。
        markedBlock = {
          ...markedBlock,
          content: trimInlineContentEnd(
            block.content,
            trailingBreaks[0].length,
          ),
        };
      }
    }

    if (Array.isArray(markedBlock.children)) {
      markedBlock = {
        ...markedBlock,
        children: prepareMarkdownBlocks(markedBlock.children),
      };
    }

    return markedBlock as TBlock;
  });
}

export async function serializeMarkdown<TBlock>(
  serializer: MarkdownSerializer<TBlock>,
  blocks: TBlock[],
): Promise<string> {
  // 大文档序列化可能阻塞数百毫秒；让出主线程确保用户交互不被延迟。
  await yieldToMain();
  // 空列表项同样是文档内容，序列化时必须保留，不能推测为临时占位。
  const serializableBlocks = prepareMarkdownBlocks(blocks);
  const markdown = await serializeQuoteListBlocks(
    serializer,
    serializableBlocks.map(encodeMarkdownText),
  );
  return normalizeSerializedCodeBlockContent(
    normalizeSerializedTableHardBreaks(normalizeMarkupHardBreaks(markdown)),
    serializableBlocks,
  ).replaceAll(STANDALONE_HARD_BREAK_SERIALIZATION_MARKER, "<br />");
}
