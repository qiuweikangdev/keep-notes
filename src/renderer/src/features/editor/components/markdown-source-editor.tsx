import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ForwardedRef,
  type KeyboardEvent,
} from "react";
import {
  restoreSourceLineEndings,
  sourceToTextarea,
} from "../lib/source-line-endings";

interface MarkdownSourceEditorProps {
  fontFamily?: string;
  fontSize?: number;
  lineHeight?: number;
  style?: CSSProperties;
  value: string;
  onChange: (value: string) => void;
  onScrollTopChange: (scrollTop: number) => void;
  resetKey?: string | null;
  scrollTop?: number;
}

interface MarkdownHeadingShortcutEvent {
  altKey: boolean;
  ctrlKey: boolean;
  key: string;
  metaKey: boolean;
  shiftKey: boolean;
}

interface MarkdownHeadingShortcutResult {
  nextSelectionEnd: number;
  nextSelectionStart: number;
  nextValue: string;
}

function getHeadingShortcutLevel(event: MarkdownHeadingShortcutEvent) {
  if (event.altKey || event.shiftKey) return null;
  if (!event.metaKey && !event.ctrlKey) return null;

  const level = Number(event.key);
  if (!Number.isInteger(level) || level < 1 || level > 6) return null;

  return level;
}

export function applyMarkdownHeadingShortcut(
  source: string,
  selectionStart: number,
  selectionEnd: number,
  level: number,
): MarkdownHeadingShortcutResult {
  const value = sourceToTextarea(source);
  const lineStart =
    selectionStart === 0 ? 0 : value.lastIndexOf("\n", selectionStart - 1) + 1;
  const nextLineBreak = value.indexOf("\n", selectionStart);
  const lineEnd = nextLineBreak === -1 ? value.length : nextLineBreak;
  const line = value.slice(lineStart, lineEnd);
  const headingMatch = line.match(/^( {0,3})(#{1,6})(?:[ \t]+|$)/);
  const leadingSpaces = headingMatch?.[1] ?? line.match(/^ {0,3}/)?.[0] ?? "";
  // 只替换当前行的标题标记，正文和其他行保持原样。
  const oldPrefixLength = headingMatch
    ? headingMatch[0].length
    : leadingSpaces.length;
  const newPrefixLength = leadingSpaces.length + level + 1;
  const nextLine = `${leadingSpaces}${"#".repeat(level)} ${line.slice(
    oldPrefixLength,
  )}`;
  const lineLengthDelta = nextLine.length - line.length;
  const contentOffsetDelta = newPrefixLength - oldPrefixLength;
  const lineContentStart = lineStart + oldPrefixLength;

  const adjustSelection = (position: number) => {
    if (position <= lineContentStart) {
      return lineStart + newPrefixLength;
    }
    if (position <= lineEnd) {
      return position + contentOffsetDelta;
    }
    return position + lineLengthDelta;
  };

  return {
    nextSelectionEnd: adjustSelection(selectionEnd),
    nextSelectionStart: adjustSelection(selectionStart),
    nextValue: restoreSourceLineEndings(
      source,
      `${value.slice(0, lineStart)}${nextLine}${value.slice(lineEnd)}`,
    ),
  };
}

function assignForwardedRef<T>(ref: ForwardedRef<T>, value: T | null) {
  if (typeof ref === "function") {
    ref(value);
    return;
  }
  if (ref) {
    ref.current = value;
  }
}

export function indentMarkdownSelection(
  source: string,
  start: number,
  end: number,
  outdent: boolean,
) {
  const value = sourceToTextarea(source);
  if (start === end && !outdent) {
    return {
      value: restoreSourceLineEndings(
        source,
        `${value.slice(0, start)}  ${value.slice(end)}`,
      ),
      start: start + 2,
      end: end + 2,
    };
  }

  // 选区末端位于下一行行首时，该行不参与缩进；所有正文必须原样保留。
  const firstLine = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  const lastPosition = end > start ? end - 1 : end;
  const nextBreak = value.indexOf("\n", lastPosition);
  const lastLine = nextBreak < 0 ? value.length : nextBreak;
  let offset = firstLine;
  let nextStart = start;
  let nextEnd = end;
  const lines = value
    .slice(firstLine, lastLine)
    .split("\n")
    .map((line) => {
      const removed = outdent
        ? (line.match(/^(?:\t| {1,2})/)?.[0].length ?? 0)
        : 0;
      const delta = outdent ? -removed : 2;
      const mapPosition = (position: number) =>
        position < offset
          ? 0
          : outdent
            ? -Math.min(removed, position - offset)
            : delta;
      nextStart += mapPosition(start);
      nextEnd += mapPosition(end);
      offset += line.length + 1;
      return outdent ? line.slice(removed) : `  ${line}`;
    });
  return {
    value: restoreSourceLineEndings(
      source,
      value.slice(0, firstLine) + lines.join("\n") + value.slice(lastLine),
    ),
    start: nextStart,
    end: nextEnd,
  };
}

function applyNativeShortcutEdit(textarea: HTMLTextAreaElement, next: string) {
  const doc = textarea.ownerDocument;
  if (doc.activeElement !== textarea || typeof doc.execCommand !== "function")
    return false;
  const current = textarea.value;
  const { selectionStart, selectionEnd, selectionDirection } = textarea;
  // 只替换快捷键影响的行内差异。Chromium 的原生编辑命令会记录撤销历史并触发 input。
  let from =
    selectionStart === 0
      ? 0
      : current.lastIndexOf("\n", selectionStart - 1) + 1;
  const lineBreak = current.indexOf("\n", selectionEnd);
  let to = lineBreak < 0 ? current.length : lineBreak;
  let nextEnd = to + next.length - current.length;
  while (to > from && nextEnd > from && current[to - 1] === next[nextEnd - 1]) {
    to--;
    nextEnd--;
  }
  while (from < to && from < nextEnd && current[from] === next[from]) from++;
  const replacement = next.slice(from, nextEnd);
  textarea.setSelectionRange(from, to);
  if (
    doc.execCommand(replacement ? "insertText" : "delete", false, replacement)
  )
    return true;
  textarea.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  return false;
}

export const MarkdownSourceEditor = forwardRef<
  HTMLTextAreaElement,
  MarkdownSourceEditorProps
>(function MarkdownSourceEditor(
  {
    fontFamily,
    fontSize,
    lineHeight,
    style,
    value,
    onChange,
    onScrollTopChange,
    resetKey = null,
    scrollTop = 0,
  },
  ref,
) {
  const initialScroll = useRef({ resetKey, scrollTop });
  const releaseTab = useRef(false);
  const composing = useRef(false);
  const pendingSelection = useRef<{
    textarea: HTMLTextAreaElement;
    value: string;
    start: number;
    end: number;
    direction: HTMLTextAreaElement["selectionDirection"];
  } | null>(null);
  useLayoutEffect(() => {
    const pending = pendingSelection.current;
    pendingSelection.current = null;
    if (!pending || pending.value !== value || !pending.textarea.isConnected)
      return;
    // 受控值提交后、下一次键盘或鼠标事件之前定位，避免下一帧覆盖用户后续操作。
    pending.textarea.setSelectionRange(
      pending.start,
      pending.end,
      pending.direction,
    );
  }, [value, resetKey]);
  const change = useCallback(
    (next: string) => onChange(restoreSourceLineEndings(value, next)),
    [onChange, value],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      // 部分输入法的候选键事件不带 isComposing，组合期内保留输入法的 Tab 和数字选词。
      if (
        composing.current ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229
      )
        return;
      // 保持 Tab 缩进习惯，同时提供一次性的原生键盘焦点导航出口。
      if (event.key === "Escape") {
        releaseTab.current = true;
        return;
      }
      if (event.key === "Shift") return;
      const navigate = releaseTab.current && event.key === "Tab";
      releaseTab.current = false;
      if (navigate) return;
      const textarea = event.currentTarget;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const applyEdit = (next: string, from: number, to: number) => {
        const direction = textarea.selectionDirection;
        if (next === value) {
          textarea.setSelectionRange(from, to, direction);
          return;
        }
        pendingSelection.current = {
          textarea,
          value: next,
          start: from,
          end: to,
          direction,
        };
        if (!applyNativeShortcutEdit(textarea, sourceToTextarea(next)))
          onChange(next);
      };

      const headingLevel = getHeadingShortcutLevel(event);
      if (headingLevel !== null) {
        event.preventDefault();
        event.stopPropagation();

        const result = applyMarkdownHeadingShortcut(
          value,
          start,
          end,
          headingLevel,
        );
        applyEdit(
          result.nextValue,
          result.nextSelectionStart,
          result.nextSelectionEnd,
        );
        return;
      }

      if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey)
        return;
      event.preventDefault();
      const result = indentMarkdownSelection(value, start, end, event.shiftKey);
      applyEdit(result.value, result.start, result.end);
    },
    [onChange, value],
  );

  const setTextareaRef = useCallback(
    (element: HTMLTextAreaElement | null) => {
      assignForwardedRef(ref, element);
      if (!element) return;
      // 同一标签改开其他文件时丢弃旧位置。切回已读标签则在挂载时恢复一次。
      if (initialScroll.current.resetKey !== resetKey) {
        composing.current = false;
        releaseTab.current = false;
        initialScroll.current = { resetKey, scrollTop: 0 };
      }
      element.scrollTop = initialScroll.current.scrollTop;
    },
    [ref, resetKey],
  );

  const editorStyle: CSSProperties = {
    // 窄分栏和浮窗按面板宽度收紧留白，宽屏保留原来的 40 / 32 像素上限。
    paddingInline: "clamp(12px, 6%, 40px)",
    paddingBlock: "clamp(12px, 5%, 32px)",
    fontFamily,
    fontSize: fontSize ? `${fontSize}px` : undefined,
    lineHeight,
  };

  return (
    <textarea
      key={resetKey ?? undefined}
      aria-label="Markdown 源码"
      aria-description="按 Esc 后再按 Tab 或 Shift+Tab，可将焦点移出编辑器。"
      className="block h-full w-full resize-none bg-transparent font-mono text-[14px] leading-7 text-[var(--text-primary)] outline-none"
      style={{ ...editorStyle, ...style }}
      value={sourceToTextarea(value)}
      spellCheck={false}
      onChange={(event) => change(event.target.value)}
      onKeyDown={handleKeyDown}
      onCompositionStart={() => {
        composing.current = true;
        releaseTab.current = false;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
      onBlur={() => {
        composing.current = false;
        releaseTab.current = false;
      }}
      onPointerDown={() => {
        releaseTab.current = false;
      }}
      onScroll={(event) => onScrollTopChange(event.currentTarget.scrollTop)}
      ref={setTextareaRef}
    />
  );
});
