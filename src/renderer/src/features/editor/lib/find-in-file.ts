export interface TextMatch {
  start: number;
  end: number;
}

export interface FindTextOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSearchPattern(query: string, options: FindTextOptions): RegExp {
  const source = options.useRegex ? query : escapeRegExp(query);
  // JS 的 \b 无法识别中文，组合音标也应视为单词的一部分。
  const word = String.raw`[\p{L}\p{M}\p{N}_]`;
  const wholeWordSource = options.wholeWord
    ? `(?<!${word})(?:${source})(?!${word})`
    : source;
  const flags = options.matchCase ? "g" : "gi";
  return new RegExp(wholeWordSource, options.wholeWord ? flags + "u" : flags);
}

export function createTextMatcher(
  query: string,
  options: FindTextOptions = {},
): ((text: string) => TextMatch[]) | null {
  if (!query) return null;
  try {
    const pattern = buildSearchPattern(query, options);
    return (text) => matchText(text, pattern);
  } catch {
    return null;
  }
}

export function findTextMatches(
  text: string,
  query: string,
  options: FindTextOptions = {},
): TextMatch[] {
  return createTextMatcher(query, options)?.(text) ?? [];
}

function matchText(text: string, pattern: RegExp): TextMatch[] {
  pattern.lastIndex = 0;
  const matches: TextMatch[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const value = match[0];
    if (value.length === 0) {
      // Unicode 模式下跳过整个码点，否则落到代理对中间时会回到原位。
      const code = text.codePointAt(pattern.lastIndex) ?? 0;
      pattern.lastIndex += pattern.unicode && code > 0xffff ? 2 : 1;
      continue;
    }
    matches.push({ start: match.index, end: match.index + value.length });
  }
  return matches;
}

export function getSteppedMatchIndex(
  currentIndex: number,
  matchCount: number,
  direction: 1 | -1,
): number {
  if (matchCount === 0) return -1;
  if (currentIndex < 0) return direction === 1 ? 0 : matchCount - 1;
  return (currentIndex + direction + matchCount) % matchCount;
}

export function replaceTextMatch(
  text: string,
  match: TextMatch | null | undefined,
  replacement: string,
): string {
  if (!match) return text;
  return `${text.slice(0, match.start)}${replacement}${text.slice(match.end)}`;
}

export function replaceAllTextMatches(
  text: string,
  matches: TextMatch[],
  replacement: string,
): string {
  if (matches.length === 0) return text;

  let result = "";
  let cursor = 0;
  for (const match of matches) {
    result += text.slice(cursor, match.start);
    result += replacement;
    cursor = match.end;
  }
  return result + text.slice(cursor);
}
