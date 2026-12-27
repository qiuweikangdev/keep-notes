import {
  BlockNoteSchema,
  createBlockSpec,
  createExtension,
  defaultInlineContentSpecs,
  createStyleSpecFromTipTapMark,
  defaultBlockSpecs,
  defaultStyleSpecs,
  getBlockInfo,
  getNodeById,
  insertBlocks,
  nodeToBlock,
  updateBlockTr,
  type CodeBlockOptions,
} from "@blocknote/core";
import {
  addDefaultPropsExternalHTML,
  parseDefaultProps,
  createCodeBlockConfig,
  createCodeBlockSpec,
  createQuoteBlockSpec,
} from "@blocknote/core/blocks";
import {
  FormattingToolbarExtension,
  SideMenuExtension,
} from "@blocknote/core/extensions";
import { Extension, InputRule, Mark as TiptapMark } from "@tiptap/core";
import Code from "@tiptap/extension-code";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import { ReplaceStep } from "@tiptap/pm/transform";
import {
  AllSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { Mark, Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import {
  createEditorCodeBlockExternalHTML,
  createEditorCodeBlockNodeView,
} from "./editor-code-block-node-view";
import { CODE_BLOCK_LANGUAGE_OPTIONS } from "./editor-code-block-languages";
import { createNumberedListIndexPlugin } from "./numbered-list-index";
import { inlineImageSpec } from "./inline-image";
import { collectTransactionChangedRanges } from "./editor-transaction-ranges";

export const editorCodeBlockSupportedLanguages: NonNullable<
  CodeBlockOptions["supportedLanguages"]
> = Object.fromEntries(
  CODE_BLOCK_LANGUAGE_OPTIONS.map((language) => [
    language.id,
    {
      name: language.label,
      aliases: language.aliases,
    },
  ]),
);

const codeBlockOptions: Partial<CodeBlockOptions> = {
  defaultLanguage: "text",
  supportedLanguages: editorCodeBlockSupportedLanguages,
};

const editorMarkdownTableAlignmentExtension = createExtension({
  key: "editor-markdown-table-alignment",
  prosemirrorPlugins: [
    new Plugin({
      key: new PluginKey("editor-inherit-row-alignment"),
      appendTransaction(transactions, _oldState, state) {
        // 插行命令用 createAndFill 创建默认空行。只在这个插入步骤中补齐列对齐，
        // 不能在导出时猜测空格的样式，也不能覆盖粘贴、撤销或用户逐格设置的格式。
        let update: Transaction | undefined;
        transactions.forEach((tr, index) => {
          if (!tr.docChanged || tr.getMeta("paste") || isHistoryTransaction(tr))
            return;
          tr.steps.forEach((step, stepIndex) => {
            if (
              !(step instanceof ReplaceStep) ||
              step.from !== step.to ||
              step.slice.content.childCount !== 1
            )
              return;
            const row = step.slice.content.firstChild;
            if (row?.type.name !== "tableRow" || row.textContent) return;
            let pos = tr.mapping.slice(stepIndex + 1).map(step.from);
            for (const later of transactions.slice(index + 1))
              pos = later.mapping.map(pos);
            const at = state.doc.resolve(pos);
            const table = at.parent;
            if (
              table.type.name !== "table" ||
              table.childCount < 2 ||
              at.nodeAfter !== row
            )
              return;
            const reference = table.child(at.index() === 0 ? 1 : 0);
            if (row.childCount !== reference.childCount) return;
            row.forEach((cell, offset, column) => {
              const original = reference.child(column);
              const alignment = original.attrs.textAlignment;
              if (
                !alignment ||
                alignment === "left" ||
                cell.attrs.textAlignment !== "left" ||
                original.attrs.colspan !== 1 ||
                cell.attrs.colspan !== 1
              )
                return;
              update ??= state.tr;
              update.setNodeMarkup(pos + offset + 1, null, {
                ...cell.attrs,
                textAlignment: alignment,
              });
            });
          });
        });
        return update ?? null;
      },
    }),
  ],
  tiptapExtensions: [
    Extension.create({
      name: "editorMarkdownTableAlignment",
      addGlobalAttributes() {
        return [
          {
            // Markdown 表格解析结果使用 align 属性；BlockNote 默认扩展只识别 data-text-alignment。
            types: ["tableCell", "tableHeader"],
            attributes: {
              textAlignment: {
                default: "left",
                parseHTML: (element: HTMLElement) => {
                  const alignment =
                    element.getAttribute("data-text-alignment") ??
                    element.getAttribute("align") ??
                    element.style.textAlign;

                  return alignment === "center" ||
                    alignment === "right" ||
                    alignment === "justify"
                    ? alignment
                    : "left";
                },
                renderHTML: (attributes: { textAlignment?: string }) => {
                  if (attributes.textAlignment === "left") return {};
                  return {
                    "data-text-alignment": attributes.textAlignment,
                  };
                },
              },
            },
          },
        ];
      },
    }),
  ],
});

const editorInlineCodeStyleSpec = createStyleSpecFromTipTapMark(
  Code.extend({
    addInputRules() {
      return [
        new InputRule({
          find: /(^|[^`])`([^`]+)`(?!`)$/,
          handler: ({ state, range, match }) => {
            if (!isCompleteInlineCodeInput(match)) return null;
            const { tr, schema } = state;
            const leadingText = match[1] ?? "";
            const codeText = match[2] ?? "";

            // 默认 markInputRule 会删除匹配到的前导字符；这里仅替换反引号包裹的片段。
            tr.replaceWith(range.from + leadingText.length, range.to, [
              schema.text(codeText, [this.type.create()]),
            ]);
          },
        }),
        new InputRule({
          find: /(^|[^`])`([^`]+)`(?!`) $/,
          handler: ({ state, range, match }) => {
            if (!isCompleteInlineCodeInput(match)) return null;
            const { tr, schema } = state;
            const leadingText = match[1] ?? "";
            const codeText = match[2] ?? "";

            // 用户先输入成对反引号再补内容并按空格时，也保留前导字符。
            tr.replaceWith(range.from + leadingText.length, range.to, [
              schema.text(codeText, [this.type.create()]),
              schema.text(" "),
            ]);
          },
        }),
      ];
    },
  }),
  "boolean",
);

const INLINE_CODE_NORMALIZER_META = "editor-inline-code-normalizer";
type InlineCodeNormalizationRange = { from: number; to: number };
const inlineCodeNormalizerPluginKey =
  new PluginKey<InlineCodeNormalizationRange | null>(
    "editor-inline-code-normalizer",
  );
const quoteListInputPluginKey = new PluginKey("editor-quote-list-input");
const inlineCodeGraphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});
const inlineCodeWordSegmenter = new Intl.Segmenter(undefined, {
  granularity: "word",
});

function getInlineCodeMarkerSpans(text: string) {
  const spans: Array<{
    from: number;
    markerLength: number;
    to: number;
    text: string;
  }> = [];
  let position = 0;

  while (position < text.length) {
    const opening = text.indexOf("`", position);
    if (opening === -1) break;
    let openingEnd = opening;
    while (text[openingEnd] === "`") openingEnd += 1;
    const markerLength = openingEnd - opening;
    const lineEnd = text.indexOf("\n", openingEnd);
    let closing = openingEnd;
    let matched = false;

    // 相同长度的连续反引号才构成结束标记；输入尚未闭合时不能把内部的单反引号提前转成代码。
    while (closing < text.length) {
      closing = text.indexOf("`", closing);
      if (closing === -1 || (lineEnd !== -1 && closing > lineEnd)) break;
      let closingEnd = closing;
      while (text[closingEnd] === "`") closingEnd += 1;
      if (closingEnd - closing === markerLength && closing > openingEnd) {
        spans.push({
          from: opening,
          markerLength,
          to: closingEnd,
          text: text.slice(openingEnd, closing),
        });
        position = closingEnd;
        matched = true;
        break;
      }
      closing = closingEnd;
    }
    if (!matched) {
      if (lineEnd === -1) break;
      position = lineEnd + 1;
    }
  }

  return spans;
}

function isCompleteInlineCodeInput(match: RegExpMatchArray) {
  const input = match.input;
  const start = match.index;
  if (input === undefined || start === undefined) return false;
  const leadingLength = match[1]?.length ?? 0;
  const markerStart = start + leadingLength;
  const markerEnd = markerStart + (match[2]?.length ?? 0) + 2;
  return getInlineCodeMarkerSpans(input).some(
    (span) => span.from === markerStart && span.to === markerEnd,
  );
}
const INLINE_CODE_EDITING_CONTENT_CLASS = "editor-inline-code__editing-content";
const INLINE_CODE_EDITING_CARET_CLASS = "editor-inline-code__editing-caret";
const INLINE_CODE_EDITING_CLOSING_BOUNDARY_CLASS =
  "editor-inline-code__editing-closing-boundary";
const INLINE_CODE_EDITING_TRAILING_CARET_CLASS =
  "editor-inline-code__editing-trailing-caret";
const INLINE_CODE_EDITING_MARKER_CLASS = "editor-inline-code__editing-marker";
const INLINE_CODE_EDITING_START_CLASS = "editor-inline-code__editing-start";
const INLINE_CODE_EDITING_END_CLASS = "editor-inline-code__editing-end";
const INLINE_CODE_COMPOSING_CONTENT_CLASS =
  "editor-inline-code__composing-content";
const INLINE_CODE_COMPOSING_EDITOR_CLASS = "editor-inline-code--composing";
const INLINE_CODE_LEADING_CLICK_SLOP = 16;
const INLINE_CODE_TRAILING_CLICK_SLOP = 16;

type InlineCodeEditingState = {
  activeRange: { from: number; to: number } | null;
  openingBoundaryPosition: number | null;
  closingBoundaryPosition: number | null;
  isComposing: boolean;
  isBlurred: boolean;
  suppressedSelectionPosition: number | null;
};

const EMPTY_INLINE_CODE_EDITING_STATE: InlineCodeEditingState = {
  activeRange: null,
  openingBoundaryPosition: null,
  closingBoundaryPosition: null,
  isComposing: false,
  isBlurred: false,
  suppressedSelectionPosition: null,
};
// Chromium 在 contenteditable=false 的反引号/光标 widget 上派发方向键时，事件目标偶尔会退化为 body。
// 记录最近一次真正接收行内代码交互的编辑器，避免这种情况下既漏接事件，又让隐藏标签页抢占事件。
let activeInlineCodeEditorView: EditorView | null = null;
const inlineCodeEditingPluginKey = new PluginKey<InlineCodeEditingState>(
  "editor-inline-code-editing",
);

type InlineCodeMarkerReplacement = {
  from: number;
  markerLength: number;
  marks: Mark[];
  text: string;
  to: number;
};

function collectInlineCodeMarkerReplacements(
  state: EditorState,
  ranges?: readonly { from: number; to: number }[],
) {
  const codeMark = state.schema.marks.code;
  if (!codeMark) return [];

  const replacements: InlineCodeMarkerReplacement[] = [];
  const visited = new Set<number>();
  const collect = (node: ProseMirrorNode, pos: number) => {
    if (node.type.spec.code) return false;
    if (!node.isText || !node.text?.includes("`")) return true;
    if (visited.has(pos)) return false;
    visited.add(pos);
    if (node.marks.some((mark) => mark.type === codeMark)) return true;
    if (node.marks.some((mark) => mark.type.name === "literalBacktick"))
      return true;
    if (state.doc.resolve(pos).parent.type.spec.code) return true;

    for (const span of getInlineCodeMarkerSpans(node.text)) {
      replacements.push({
        from: pos + span.from,
        markerLength: span.markerLength,
        marks: [...node.marks, codeMark.create()],
        text: span.text,
        to: pos + span.to,
      });
    }

    return true;
  };
  if (ranges) {
    // 输入只访问修改范围所在的文本节点，不能先读取全文长度或遍历全文再过滤。
    ranges.forEach(({ from, to }) => state.doc.nodesBetween(from, to, collect));
  } else {
    state.doc.descendants(collect);
  }
  return replacements.toSorted((left, right) => left.from - right.from);
}

function createInlineCodeMarkerNormalizationTransaction(
  state: EditorState,
  replacements: InlineCodeMarkerReplacement[],
) {
  if (replacements.length === 0) return null;

  const tr = state.tr;
  for (let index = replacements.length - 1; index >= 0; index -= 1) {
    const replacement = replacements[index];
    tr.replaceWith(
      replacement.from,
      replacement.to,
      state.schema.text(replacement.text, replacement.marks),
    );
  }

  if (
    state.selection.empty &&
    replacements.some((replacement) => replacement.to === state.selection.from)
  ) {
    tr.setStoredMarks(
      state.selection.$from
        .marks()
        .filter((mark) => mark.type !== state.schema.marks.code),
    );
  }

  const completedMultiBacktickCode = replacements.find(
    (replacement) =>
      replacement.markerLength > 1 &&
      state.selection.empty &&
      replacement.to === state.selection.from,
  );
  if (completedMultiBacktickCode) {
    const activeRange = {
      from: tr.mapping.map(completedMultiBacktickCode.from, -1),
      to: tr.mapping.map(completedMultiBacktickCode.to, 1),
    };
    // 多反引号的结束标记刚输入完毕时，下一次输入应接在代码外侧。
    tr.setMeta(inlineCodeEditingPluginKey, {
      activeRange,
      openingBoundaryPosition: null,
      closingBoundaryPosition: activeRange.to,
      isComposing: false,
      isBlurred: false,
      suppressedSelectionPosition: null,
    });
  }

  return tr.docChanged ? tr.setMeta(INLINE_CODE_NORMALIZER_META, true) : null;
}

// ProseMirror 文档不可变。切换窗格只改变选区时复用上次检查，编辑后的新根节点仍会重新扫描。
const normalizedInlineCodeDocuments = new WeakSet<ProseMirrorNode>();

export function normalizeInlineCodeMarkers(editor: {
  prosemirrorView: EditorView;
}) {
  const view = editor.prosemirrorView;
  const { doc } = view.state;
  if (normalizedInlineCodeDocuments.has(doc)) return;
  const replacements = collectInlineCodeMarkerReplacements(view.state);
  const transaction = createInlineCodeMarkerNormalizationTransaction(
    view.state,
    replacements,
  );
  if (transaction) view.dispatch(transaction);
  else normalizedInlineCodeDocuments.add(doc);
}

const inlineCodeNormalizerExtension = createExtension({
  key: "editor-inline-code-normalizer",
  prosemirrorPlugins: [
    new Plugin<InlineCodeNormalizationRange | null>({
      key: inlineCodeNormalizerPluginKey,
      state: {
        init: () => null,
        apply(transaction, pendingRange, oldState) {
          if (transaction.getMeta(INLINE_CODE_NORMALIZER_META)) return null;
          const isComposing =
            transaction.getMeta(inlineCodeEditingPluginKey)?.isComposing ??
            inlineCodeEditingPluginKey.getState(oldState)?.isComposing;
          if (!transaction.docChanged || (!isComposing && !pendingRange))
            return pendingRange;

          const ranges = isComposing
            ? collectTransactionChangedRanges([transaction]).ranges
            : [];
          if (pendingRange) {
            ranges.push({
              from: Math.max(0, transaction.mapping.map(pendingRange.from, -1)),
              to: Math.min(
                transaction.doc.content.size,
                transaction.mapping.map(pendingRange.to, 1),
              ),
            });
          }
          // 候选词可能连续替换、删除和移动；只记录映射后的局部范围，结束时再转换。
          return ranges.length === 0
            ? null
            : {
                from: Math.min(...ranges.map((range) => range.from)),
                to: Math.max(...ranges.map((range) => range.to)),
              };
        },
      },
      appendTransaction(transactions, _oldState, newState) {
        if (inlineCodeEditingPluginKey.getState(newState)?.isComposing)
          return null;
        const pendingRange = inlineCodeNormalizerPluginKey.getState(newState);
        if (
          !pendingRange &&
          !transactions.some((transaction) => transaction.docChanged)
        ) {
          return null;
        }
        if (
          transactions.some((transaction) =>
            transaction.getMeta(INLINE_CODE_NORMALIZER_META),
          )
        ) {
          return null;
        }

        const { ranges } = collectTransactionChangedRanges(transactions);
        if (pendingRange) ranges.push(pendingRange);
        const replacements = collectInlineCodeMarkerReplacements(
          newState,
          ranges,
        );

        // 某些输入路径不会触发 input rule，这里在事务尾部兜底清理 Markdown 反引号。
        const normalized = createInlineCodeMarkerNormalizationTransaction(
          newState,
          replacements,
        );
        // 即使用户最终撤销了成对标记，也要清除候选期范围，避免后续选区移动反复扫描。
        return (
          normalized ??
          (pendingRange
            ? newState.tr
                .setMeta(INLINE_CODE_NORMALIZER_META, true)
                .setMeta("addToHistory", false)
            : null)
        );
      },
    }),
  ],
});

function findInlineCodeRange(
  state: EditorState,
  position: number,
  includeBoundaries = false,
) {
  const $position = state.doc.resolve(position);
  if ($position.parent.type.spec.code) return null;

  const codeMark = state.schema.marks.code;
  if (!codeMark) return null;

  const parentStart = $position.start();
  const codeRanges: Array<{ from: number; to: number }> = [];
  let currentRange: { from: number; to: number } | null = null;
  $position.parent.forEach((node, offset) => {
    const from = parentStart + offset;
    const to = from + node.nodeSize;
    const isInlineCodeText =
      node.isText && node.marks.some((mark) => mark.type === codeMark);
    if (isInlineCodeText) {
      // 大文档解析、输入法和叠加文字样式都可能拆分文本节点；连续 code mark 仍属于同一段行内代码。
      if (currentRange?.to === from) currentRange.to = to;
      else {
        currentRange = { from, to };
        codeRanges.push(currentRange);
      }
      return;
    }

    currentRange = null;
  });

  return (
    codeRanges.find((range) =>
      includeBoundaries
        ? position >= range.from && position <= range.to
        : position > range.from && position < range.to,
    ) ?? null
  );
}

function findTrailingInlineCodeAtPointer(
  view: EditorView,
  eventTarget: Element | null,
  event: MouseEvent,
) {
  const blockContent = eventTarget?.closest(".bn-block-content");
  const inlineContent =
    eventTarget?.closest(".bn-inline-content") ??
    blockContent?.querySelector(".bn-inline-content");
  const searchRoot = inlineContent ?? view.dom;

  let closestCode: Element | null = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const inlineCode of searchRoot.querySelectorAll(
    "code:not(.editor-code-block__content)",
  )) {
    const bounds = inlineCode.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) continue;
    const trailingDistance = event.clientX - bounds.right;
    if (
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom ||
      trailingDistance < 0 ||
      trailingDistance > INLINE_CODE_TRAILING_CLICK_SLOP ||
      trailingDistance >= closestDistance
    ) {
      continue;
    }
    let range = findInlineCodeRangeFromElement(view, inlineCode);
    if (!range) {
      const insidePosition = view.posAtCoords({
        left: Math.max(bounds.left, bounds.right - 1),
        top: Math.min(
          bounds.bottom - 1,
          Math.max(bounds.top + 1, event.clientY),
        ),
      })?.pos;
      range =
        insidePosition === undefined
          ? null
          : findInlineCodeRange(view.state, insidePosition, true);
    }
    if (!range) continue;

    closestCode = inlineCode;
    closestDistance = trailingDistance;
  }

  return closestCode;
}

function findLeadingInlineCodeAtPointer(
  view: EditorView,
  eventTarget: Element | null,
  event: MouseEvent,
) {
  const blockContent = eventTarget?.closest(".bn-block-content");
  const inlineContent =
    eventTarget?.closest(".bn-inline-content") ??
    blockContent?.querySelector(".bn-inline-content");
  const searchRoot = inlineContent ?? view.dom;

  let closestCode: Element | null = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const inlineCode of searchRoot.querySelectorAll(
    "code:not(.editor-code-block__content)",
  )) {
    const bounds = inlineCode.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) continue;
    const leadingDistance = bounds.left - event.clientX;
    if (
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom ||
      leadingDistance < 0 ||
      leadingDistance > INLINE_CODE_LEADING_CLICK_SLOP ||
      leadingDistance >= closestDistance
    ) {
      continue;
    }

    let range = findInlineCodeRangeFromElement(view, inlineCode);
    if (!range) {
      const insidePosition = view.posAtCoords({
        left: Math.min(
          bounds.right - 1,
          Math.max(bounds.left + 1, event.clientX),
        ),
        top: Math.min(
          bounds.bottom - 1,
          Math.max(bounds.top + 1, event.clientY),
        ),
      })?.pos;
      range =
        insidePosition === undefined
          ? null
          : findInlineCodeRange(view.state, insidePosition, true);
    }
    if (!range) continue;

    closestCode = inlineCode;
    closestDistance = leadingDistance;
  }

  return closestCode;
}

function isPointerBeforeInlineCode(inlineCode: Element, event: MouseEvent) {
  const bounds = inlineCode.getBoundingClientRect();
  return (
    bounds.width > 0 &&
    bounds.height > 0 &&
    event.clientY >= bounds.top &&
    event.clientY <= bounds.bottom &&
    event.clientX <= bounds.left &&
    bounds.left - event.clientX <= INLINE_CODE_LEADING_CLICK_SLOP
  );
}

function getInlineCodeFromPointerEvent(view: EditorView, event: MouseEvent) {
  const eventTarget =
    event.target instanceof Element
      ? event.target
      : ((event.target as { parentElement?: Element | null } | null)
          ?.parentElement ?? null);

  // 可见反引号 widget 位于 code mark 外侧；点击开头反引号时要沿相邻兄弟节点找回对应 code，不能把它当成编辑器外部点击。
  const marker = eventTarget?.closest(`.${INLINE_CODE_EDITING_MARKER_CLASS}`);
  if (marker) {
    const markerIsStart = marker.classList.contains(
      `${INLINE_CODE_EDITING_MARKER_CLASS}--start`,
    );
    const adjacentCode = markerIsStart
      ? marker.nextElementSibling
      : marker.previousElementSibling;
    if (adjacentCode?.matches("code:not(.editor-code-block__content)")) {
      return adjacentCode;
    }
  }

  let inlineCode = eventTarget?.closest(
    "code:not(.editor-code-block__content)",
  );
  if (inlineCode) {
    const contentBounds = inlineCode.getBoundingClientRect();
    const hasMeasurableBounds =
      contentBounds.width > 0 && contentBounds.height > 0;
    const pointerIsInsideContent =
      event.clientX >= contentBounds.left &&
      event.clientX <= contentBounds.right &&
      event.clientY >= contentBounds.top &&
      event.clientY <= contentBounds.bottom;
    if (!hasMeasurableBounds || pointerIsInsideContent) return inlineCode;
  }

  // 行尾 code 的视觉末端允许少量命中余量，保证点击最后字符右缘也能落到 code 末尾。
  return (
    findLeadingInlineCodeAtPointer(view, eventTarget, event) ??
    findTrailingInlineCodeAtPointer(view, eventTarget, event)
  );
}

function isPointerAfterInlineCode(inlineCode: Element, event: MouseEvent) {
  const marker = getInlineCodeEditingMarkerFromPointerEvent(event);
  if (marker?.classList.contains(`${INLINE_CODE_EDITING_MARKER_CLASS}--end`))
    return true;
  const bounds = inlineCode.getBoundingClientRect();
  return (
    bounds.width > 0 &&
    bounds.height > 0 &&
    event.clientY >= bounds.top &&
    event.clientY <= bounds.bottom &&
    event.clientX > bounds.right &&
    event.clientX - bounds.right <= INLINE_CODE_TRAILING_CLICK_SLOP
  );
}

function getInlineCodeEditingMarkerFromPointerEvent(event: MouseEvent) {
  const eventTarget =
    event.target instanceof Element
      ? event.target
      : ((event.target as { parentElement?: Element | null } | null)
          ?.parentElement ?? null);
  return eventTarget?.closest(`.${INLINE_CODE_EDITING_MARKER_CLASS}`) ?? null;
}

function isInlineCodeEventForView(view: EditorView, event: Event) {
  const eventTarget = event.target;
  if (!(eventTarget instanceof Node)) return false;
  if (view.dom.contains(eventTarget)) return true;

  // 行尾收缩空白的命中目标可能是 editorView 外层容器；只允许该容器只承载当前一个编辑器，避免隐藏标签页也响应同一事件。
  const targetElement = eventTarget as Element;
  if (!targetElement.contains(view.dom)) return false;
  return (
    !targetElement.querySelectorAll ||
    targetElement.querySelectorAll('[contenteditable="true"]').length <= 1
  );
}

function isInlineCodeKeyboardEventForView(view: EditorView, event: Event) {
  const target = event.target;
  if (target instanceof Node && view.dom.contains(target)) return true;

  const ownerDocument = view.dom.ownerDocument;
  if (
    target !== ownerDocument &&
    target !== ownerDocument.body &&
    target !== ownerDocument.documentElement &&
    target !== ownerDocument.defaultView
  ) {
    return false;
  }
  const focusedElement = ownerDocument.activeElement;
  // widget 的 body 事件只在没有其他控件占用焦点时兜底，不能把搜索框或其他编辑器的输入写回旧选区。
  return (
    (!focusedElement ||
      focusedElement === ownerDocument.body ||
      focusedElement === ownerDocument.documentElement ||
      view.dom.contains(focusedElement)) &&
    (view.hasFocus() || activeInlineCodeEditorView === view)
  );
}

function findInlineCodeRangeFromElement(view: EditorView, inlineCode: Element) {
  const domOffsets = [0, inlineCode.childNodes.length];
  for (const domOffset of domOffsets) {
    try {
      const position = view.posAtDOM(inlineCode, domOffset);
      const range = findInlineCodeRange(view.state, position, true);
      if (range) return range;
    } catch {
      // DOM 正在由 ProseMirror 重绘时可能暂时无法映射，继续回退到坐标位置。
    }
  }

  return null;
}

function getInlineCodePointerPosition(
  view: EditorView,
  inlineCode: Element,
  event: MouseEvent,
  range: { from: number; to: number },
) {
  const ownerDocument = inlineCode.ownerDocument;
  const nativeCaret = ownerDocument.caretPositionFromPoint?.(
    event.clientX,
    event.clientY,
  );
  const nativeRange = nativeCaret
    ? null
    : ownerDocument.caretRangeFromPoint?.(event.clientX, event.clientY);
  const nativeNode = nativeCaret?.offsetNode ?? nativeRange?.startContainer;
  const nativeOffset = nativeCaret?.offset ?? nativeRange?.startOffset;
  if (
    nativeNode?.nodeType === Node.TEXT_NODE &&
    inlineCode.contains(nativeNode) &&
    nativeOffset !== undefined
  ) {
    try {
      // 优先使用浏览器的文字命中结果；长代码点击和拖选无需逐字符读取布局。
      const position = view.posAtDOM(nativeNode, nativeOffset);
      if (position >= range.from && position <= range.to) return position;
    } catch {
      // 重绘期间 DOM 映射可能失效，继续使用字符矩形兜底。
    }
  }
  const walker = ownerDocument.createTreeWalker(
    inlineCode,
    NodeFilter.SHOW_TEXT,
  );
  let closestPosition: number | undefined;
  let closestDistance = Number.POSITIVE_INFINITY;
  let textNode = walker.nextNode();

  while (textNode) {
    const parent = textNode.parentElement;
    const isPointerWidget = parent
      ? parent.closest(
          `.${INLINE_CODE_EDITING_MARKER_CLASS}, .${INLINE_CODE_EDITING_CARET_CLASS}, .${INLINE_CODE_EDITING_TRAILING_CARET_CLASS}`,
        ) !== null
      : false;
    if (!isPointerWidget) {
      const textLength = textNode.textContent?.length ?? 0;
      for (let offset = 0; offset < textLength; offset += 1) {
        try {
          const domRange = ownerDocument.createRange();
          // 不使用折叠 Range 测量光标位置：Chromium 在带有 contenteditable=false
          // widget 的行内代码中，折叠 Range 可能返回 0x0 矩形，导致所有点击都回退到代码开头。
          const characterEnd = offset + 1;
          domRange.setStart(textNode, offset);
          domRange.setEnd(textNode, characterEnd);
          const fallbackRect = domRange.getBoundingClientRect();
          let rect = fallbackRect;
          try {
            rect = domRange.getClientRects()[0] ?? fallbackRect;
          } catch {
            // 测试环境或 Chromium 布局尚未完成时，使用单个 Range 的矩形。
          }
          if (rect.width <= 0 && rect.height <= 0) continue;
          if (event.clientY < rect.top || event.clientY > rect.bottom) {
            continue;
          }

          const considerBoundary = (positionOffset: number, x: number) => {
            const position = view.posAtDOM(textNode!, positionOffset);
            if (position < range.from || position > range.to) return;
            const distance = Math.abs(event.clientX - x);
            if (distance < closestDistance) {
              closestDistance = distance;
              closestPosition = position;
            }
          };
          considerBoundary(offset, rect.left);
          considerBoundary(characterEnd, rect.right);
        } catch {
          // DOM 正在由 ProseMirror 重绘时，回退到 posAtCoords。
        }
      }
    }
    textNode = walker.nextNode();
  }

  return closestPosition;
}

function findInlineCodeRangeForSelection(state: EditorState) {
  const { selection } = state;
  const range = findInlineCodeRange(state, selection.from, true);
  if (!range || selection.from < range.from || selection.to > range.to) {
    return null;
  }

  return range;
}

function hasInlineContentAfterRange(
  state: EditorState,
  range: { from: number; to: number },
) {
  const $position = state.doc.resolve(range.to);
  let hasFollowingContent = false;
  $position.parent.forEach((_node, offset) => {
    if ($position.start() + offset >= range.to) {
      hasFollowingContent = true;
    }
  });
  return hasFollowingContent;
}

function activateInlineCodeEditingFromSelection(view: EditorView) {
  const { selection } = view.state;
  if (!selection.empty) return null;

  const editingState =
    inlineCodeEditingPluginKey.getState(view.state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;
  if (
    editingState.suppressedSelectionPosition === selection.from ||
    editingState.activeRange
  ) {
    if (editingState.activeRange && editingState.isBlurred) {
      // 恢复焦点只更新失焦状态，必须保留光标在右反引号内外的区别。
      view.dispatch(
        view.state.tr.setMeta(inlineCodeEditingPluginKey, {
          ...editingState,
          isBlurred: false,
        }),
      );
    }
    return editingState.activeRange;
  }

  const range = findInlineCodeRange(view.state, selection.from, true);
  // 开头位置仍与 code 外侧共享，不能自动误判；末尾位置对应关闭反引号左侧，失焦后继续输入时应重新进入 code。
  if (!range || selection.from <= range.from || selection.from > range.to) {
    return null;
  }

  view.dispatch(
    view.state.tr.setMeta(inlineCodeEditingPluginKey, {
      activeRange: range,
      openingBoundaryPosition: null,
      closingBoundaryPosition: null,
      isComposing: editingState.isComposing,
      suppressedSelectionPosition: null,
    }),
  );
  return range;
}

function restoreInlineCodeEditingOnFocus(view: EditorView) {
  activateInlineCodeEditingFromSelection(view);
}

function findInlineCodeTrailingTextRange(
  state: EditorState,
  range: { from: number; to: number },
) {
  const text = state.doc.textBetween(range.from, range.to);
  const trailingCharacter = Array.from(text).at(-1);
  if (!trailingCharacter) return null;

  return {
    from: range.to - trailingCharacter.length,
    to: range.to,
  };
}

type PureInlineCodeBlockRanges = {
  blocks: Array<{ range: { from: number; to: number } | null }>;
  indexByStart: Map<number, number>;
};

const pureInlineCodeBlockRangesByDocument = new WeakMap<
  ProseMirrorNode,
  PureInlineCodeBlockRanges
>();

function getPureInlineCodeBlockRanges(state: EditorState) {
  const cached = pureInlineCodeBlockRangesByDocument.get(state.doc);
  if (cached) return cached;

  const codeMark = state.schema.marks.code;
  const result: PureInlineCodeBlockRanges = {
    blocks: [],
    indexByStart: new Map(),
  };
  if (!codeMark) return result;

  state.doc.descendants((node, position) => {
    if (node.type.name !== "blockContainer") return true;

    const blockContent = node.firstChild;
    let isPureInlineCode = blockContent?.inlineContent === true;
    let codeFrom: number | null = null;
    let codeTo: number | null = null;
    let codeEnded = false;
    blockContent?.forEach((child, offset) => {
      const isCodeText =
        child.isText && child.marks.some((mark) => mark.type === codeMark);
      if (isCodeText && !codeEnded) {
        codeFrom ??= position + 2 + offset;
        codeTo = position + 2 + offset + child.nodeSize;
        return;
      }
      if (child.isText && child.text?.trim() === "") {
        if (codeFrom !== null) codeEnded = true;
        return;
      }
      isPureInlineCode = false;
    });

    const range =
      isPureInlineCode && codeFrom !== null && codeTo !== null
        ? { from: codeFrom, to: codeTo }
        : null;
    if (range) result.indexByStart.set(range.from, result.blocks.length);
    result.blocks.push({ range });
    return true;
  });

  // ProseMirror 文档不可变；选区移动时复用索引，正文变更后由新文档自动失效。
  pureInlineCodeBlockRangesByDocument.set(state.doc, result);
  return result;
}

function inlineCodeGraphemeColumn(text: string, offset: number) {
  let column = 0;
  for (const segment of inlineCodeGraphemeSegmenter.segment(text)) {
    if (segment.index + segment.segment.length > offset) break;
    column += 1;
  }
  return column;
}

function inlineCodeGraphemeOffset(text: string, column: number) {
  let offset = 0;
  for (const segment of inlineCodeGraphemeSegmenter.segment(text)) {
    if (column <= 0) break;
    offset += segment.segment.length;
    column -= 1;
  }
  return offset;
}

function isInlineCodeEditingActive(state: EditorState) {
  const editingState =
    inlineCodeEditingPluginKey.getState(state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;

  return (
    editingState.activeRange !== null ||
    (editingState.suppressedSelectionPosition !== state.selection.from &&
      findInlineCodeRange(state, state.selection.from) !== null)
  );
}

function movePureInlineCodeCaret(view: EditorView, direction: -1 | 1) {
  if (!view.state.selection.empty) return false;

  const editingState =
    inlineCodeEditingPluginKey.getState(view.state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;
  if (editingState.suppressedSelectionPosition === view.state.selection.from) {
    return false;
  }
  const activeRange =
    editingState.activeRange ??
    findInlineCodeRange(view.state, view.state.selection.from, true);
  if (!activeRange) return false;

  // 自动换行的代码仍应由浏览器在当前段落内上下移动；仅到达首末视觉行时跨块。
  if (!view.endOfTextblock(direction === -1 ? "up" : "down")) return false;

  const { blocks, indexByStart } = getPureInlineCodeBlockRanges(view.state);
  const currentIndex = indexByStart.get(activeRange.from);
  if (currentIndex === undefined) return false;

  const targetRange = blocks[currentIndex + direction]?.range;
  if (!targetRange) return false;

  // 跨块时按可见字符列落点，不能把光标放进 emoji 或组合字符的 UTF-16 中间。
  const currentText = view.state.doc.textBetween(
    activeRange.from,
    activeRange.to,
  );
  const targetText = view.state.doc.textBetween(
    targetRange.from,
    targetRange.to,
  );
  const column = inlineCodeGraphemeColumn(
    currentText,
    view.state.selection.from - activeRange.from,
  );
  const targetOffset = inlineCodeGraphemeOffset(targetText, column);
  view.dispatch(
    view.state.tr
      .setSelection(
        TextSelection.create(view.state.doc, targetRange.from + targetOffset),
      )
      .setMeta(inlineCodeEditingPluginKey, {
        activeRange: targetRange,
        openingBoundaryPosition: null,
        closingBoundaryPosition: null,
        suppressedSelectionPosition: null,
      })
      .scrollIntoView(),
  );
  return true;
}

function getInlineCodeHorizontalNavigation(event: KeyboardEvent) {
  const normalizedKey = event.key.toLowerCase();
  const direction =
    event.code === "ArrowLeft" ||
    normalizedKey === "arrowleft" ||
    normalizedKey === "left"
      ? -1
      : event.code === "ArrowRight" ||
          normalizedKey === "arrowright" ||
          normalizedKey === "right"
        ? 1
        : 0;
  const boundary: "start" | "end" | null =
    event.code === "Home" || normalizedKey === "home"
      ? "start"
      : event.code === "End" || normalizedKey === "end"
        ? "end"
        : null;

  if (
    (direction === 0 && boundary === null) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return null;
  }

  return { boundary, direction: direction as -1 | 1 };
}

function moveInlineCodeCaretHorizontally(view: EditorView, direction: -1 | 1) {
  if (!view.state.selection.empty) return false;

  const editingState =
    inlineCodeEditingPluginKey.getState(view.state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;
  if (editingState.suppressedSelectionPosition === view.state.selection.from) {
    return false;
  }

  const activeRange =
    editingState.activeRange ??
    findInlineCodeRange(view.state, view.state.selection.from, true);
  if (
    !activeRange ||
    view.state.selection.from < activeRange.from ||
    view.state.selection.from > activeRange.to
  ) {
    return false;
  }

  const selectionAtVirtualOpeningBoundary =
    editingState.openingBoundaryPosition === activeRange.from &&
    (view.state.selection.from === activeRange.from ||
      view.state.selection.from === activeRange.from + 1);
  if (selectionAtVirtualOpeningBoundary) {
    if (direction === 1) {
      // 原生选区被校正到首字符后时，右移仍只应进入代码首位，不能再跳过首字符。
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, activeRange.from))
          .setMeta(inlineCodeEditingPluginKey, {
            activeRange,
            openingBoundaryPosition: null,
            closingBoundaryPosition: null,
            suppressedSelectionPosition: null,
          }),
      );
      view.focus();
      return true;
    }

    if (view.state.selection.from === activeRange.from + 1) {
      // 左移先把浏览器校正的位置锚回虚拟边界；下一次左移才离开行内代码。
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, activeRange.from))
          .setMeta(inlineCodeEditingPluginKey, {
            activeRange,
            openingBoundaryPosition: activeRange.from,
            closingBoundaryPosition: null,
            suppressedSelectionPosition: null,
          }),
      );
      view.focus();
      return true;
    }
  }

  const selectionAtVirtualClosingBoundary =
    editingState.closingBoundaryPosition === activeRange.to &&
    view.state.selection.from === activeRange.to;
  if (selectionAtVirtualClosingBoundary) {
    if (direction === -1) {
      // 关闭反引号右侧的虚拟位置与代码末尾共用文档位置；左移先回到关闭反引号左侧。
      view.dispatch(
        view.state.tr.setMeta(inlineCodeEditingPluginKey, {
          activeRange,
          openingBoundaryPosition: null,
          closingBoundaryPosition: null,
          suppressedSelectionPosition: null,
        }),
      );
      view.focus();
      return true;
    }

    // 第二次右移才真正离开行内代码，避免第一次到达末尾时编辑态突然消失。
    view.dispatch(
      view.state.tr.setMeta(inlineCodeEditingPluginKey, {
        activeRange: null,
        openingBoundaryPosition: null,
        closingBoundaryPosition: null,
        suppressedSelectionPosition: view.state.selection.from,
      }),
    );
    return true;
  }

  if (
    direction === 1 &&
    view.state.selection.from === activeRange.to &&
    hasInlineContentAfterRange(view.state, activeRange) &&
    editingState.closingBoundaryPosition !== activeRange.to
  ) {
    // 行尾的文档位置与关闭反引号右侧共用；第一次右移只切换到虚拟关闭边界。
    // 这里必须先于“离开代码”的分支执行，避免末尾文档位置被当成普通文本边界。
    view.dispatch(
      view.state.tr.setMeta(inlineCodeEditingPluginKey, {
        activeRange,
        openingBoundaryPosition: null,
        closingBoundaryPosition: activeRange.to,
        suppressedSelectionPosition: null,
      }),
    );
    view.focus();
    return true;
  }

  if (
    direction === 1 &&
    view.state.selection.from === activeRange.to &&
    !hasInlineContentAfterRange(view.state, activeRange)
  ) {
    // 行内代码已经位于段落末尾时交还原生 ArrowRight，让 BlockNote 保留可退出 code mark 的行为。
    return false;
  }

  if (
    direction === 1 &&
    view.state.selection.from === activeRange.from &&
    editingState.openingBoundaryPosition === activeRange.from
  ) {
    // 虚拟光标和代码首位共用文档位置；右移只切换回反引号之后，不能跳过首个字符。
    view.dispatch(
      view.state.tr.setMeta(inlineCodeEditingPluginKey, {
        activeRange,
        openingBoundaryPosition: null,
        closingBoundaryPosition: null,
        suppressedSelectionPosition: null,
      }),
    );
    return true;
  }

  const text = view.state.doc.textBetween(activeRange.from, activeRange.to);
  const offset = view.state.selection.from - activeRange.from;
  const grapheme = inlineCodeGraphemeSegmenter
    .segment(text)
    .containing(direction === -1 ? offset - 1 : offset);
  // ProseMirror 使用 UTF-16 坐标；方向键必须按可见字符移动，避免把 emoji 或组合字符拆开。
  const targetPosition = grapheme
    ? activeRange.from +
      grapheme.index +
      (direction === 1 ? grapheme.segment.length : 0)
    : view.state.selection.from + direction;
  if (targetPosition < activeRange.from || targetPosition > activeRange.to) {
    if (
      direction === -1 &&
      view.state.selection.from === activeRange.from &&
      editingState.openingBoundaryPosition !== activeRange.from
    ) {
      // 行首的文档位置与反引号后的首字符位置相同；第一次左移只切换到反引号左侧的虚拟光标。
      view.dispatch(
        view.state.tr.setMeta(inlineCodeEditingPluginKey, {
          activeRange,
          openingBoundaryPosition: activeRange.from,
          closingBoundaryPosition: null,
          suppressedSelectionPosition: null,
        }),
      );
      // 装饰光标是不可编辑 widget；切到虚拟边界后主动恢复编辑器焦点，保证反引号和光标样式仍处于编辑态。
      view.focus();
      return true;
    }

    // 同一个文档位置既可能是代码内首位，也可能是代码外侧边界；离开时清掉装饰态，避免双光标。
    view.dispatch(
      view.state.tr.setMeta(inlineCodeEditingPluginKey, {
        activeRange: null,
        openingBoundaryPosition: null,
        closingBoundaryPosition: null,
        suppressedSelectionPosition: view.state.selection.from,
      }),
    );
    return true;
  }

  // 自定义反引号和光标 widget 会让浏览器在列表首位把 ArrowLeft 吞掉；这里用文档位置显式推进一个字符。
  view.dispatch(
    view.state.tr
      .setSelection(TextSelection.create(view.state.doc, targetPosition))
      .setMeta(inlineCodeEditingPluginKey, {
        activeRange,
        openingBoundaryPosition: null,
        closingBoundaryPosition: null,
        suppressedSelectionPosition: null,
      }),
  );
  return true;
}

function moveInlineCodeCaretToBoundary(
  view: EditorView,
  boundary: "start" | "end",
) {
  if (!view.state.selection.empty) return false;

  const editingState =
    inlineCodeEditingPluginKey.getState(view.state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;
  if (editingState.suppressedSelectionPosition === view.state.selection.from) {
    return false;
  }

  const activeRange =
    editingState.activeRange ??
    findInlineCodeRange(view.state, view.state.selection.from, true);
  if (
    !activeRange ||
    view.state.selection.from < activeRange.from ||
    view.state.selection.from > activeRange.to
  ) {
    return false;
  }

  const textblockBoundary =
    boundary === "start"
      ? view.state.selection.$from.start()
      : view.state.selection.$from.end();
  if (
    (boundary === "start"
      ? activeRange.from !== textblockBoundary
      : activeRange.to !== textblockBoundary) ||
    !view.endOfTextblock(boundary === "start" ? "up" : "down")
  ) {
    // 混排或自动换行时，Home/End 应按视觉行移动，而不是跳到代码片段边界。
    return false;
  }

  const targetPosition =
    boundary === "start" ? activeRange.from : activeRange.to;
  const entersVirtualClosingBoundary =
    boundary === "end" && hasInlineContentAfterRange(view.state, activeRange);
  view.dispatch(
    view.state.tr
      .setSelection(TextSelection.create(view.state.doc, targetPosition))
      .setMeta(inlineCodeEditingPluginKey, {
        activeRange,
        openingBoundaryPosition: boundary === "start" ? activeRange.from : null,
        closingBoundaryPosition: entersVirtualClosingBoundary
          ? activeRange.to
          : null,
        isBlurred: false,
        suppressedSelectionPosition: null,
      }),
  );
  view.focus();
  return true;
}

function insertInlineCodeBoundaryText(view: EditorView, text: string) {
  const editingState =
    inlineCodeEditingPluginKey.getState(view.state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;
  const activeRange = editingState.activeRange;
  const selection = view.state.selection;
  if (
    activeRange &&
    editingState.closingBoundaryPosition === activeRange.to &&
    selection.empty &&
    selection.from === activeRange.to &&
    !editingState.isComposing &&
    text &&
    !text.includes("\n")
  ) {
    // 右侧虚拟光标与代码末尾共享文档坐标，但输入必须落在 code mark 外。
    const marks = (view.state.storedMarks ?? selection.$from.marks()).filter(
      (mark) => mark.type !== view.state.schema.marks.code,
    );
    const position = activeRange.to + text.length;
    const tr = view.state.tr.insert(
      activeRange.to,
      view.state.schema.text(text, marks),
    );
    tr.setSelection(TextSelection.create(tr.doc, position))
      .setStoredMarks(marks)
      .setMeta(inlineCodeEditingPluginKey, {
        ...EMPTY_INLINE_CODE_EDITING_STATE,
        suppressedSelectionPosition: position,
      });
    view.dispatch(tr);
    view.focus();
    return true;
  }
  const selectionAtVirtualBoundary =
    selection.from === activeRange?.from ||
    (activeRange !== null && selection.from === activeRange.from + 1);

  if (
    !activeRange ||
    editingState.openingBoundaryPosition !== activeRange.from ||
    editingState.isComposing ||
    !text ||
    text.includes("\n") ||
    !view.state.selection.empty ||
    !selectionAtVirtualBoundary
  ) {
    return false;
  }

  // 边界输入也必须经过 Markdown 规则（例如行首的“- ”），否则直接插入会阻断列表转换。
  // 仅调用输入规则插件，避免再次进入当前 handleTextInput 造成递归。
  const position = activeRange.from;
  for (const plugin of view.state.plugins) {
    if (
      plugin.spec.isInputRules &&
      plugin.props.handleTextInput?.call(
        plugin,
        view,
        position,
        position,
        text,
        () => view.state.tr.insertText(text, position, position),
      )
    ) {
      return true;
    }
  }

  // 浏览器同步 contenteditable 选区时，虚拟边界偶尔会短暂落到首字符后一个位置；仍按边界处理，避免连续输入逐字进入 code mark。
  const insertedLength = text.length;
  const nextCodeRange = {
    from: activeRange.from + insertedLength,
    to: activeRange.to + insertedLength,
  };
  const transaction = view.state.tr.replaceWith(
    activeRange.from,
    activeRange.from,
    view.state.schema.text(text),
  );
  transaction
    .setSelection(
      TextSelection.create(transaction.doc, activeRange.from + insertedLength),
    )
    .setMeta(inlineCodeEditingPluginKey, {
      activeRange: nextCodeRange,
      openingBoundaryPosition: nextCodeRange.from,
      closingBoundaryPosition: null,
      isComposing: false,
      isBlurred: false,
      suppressedSelectionPosition: null,
    });
  view.dispatch(transaction);
  view.focus();
  return true;
}

function insertInlineCodeEditingText(view: EditorView, text: string) {
  activateInlineCodeEditingFromSelection(view);
  const editingState =
    inlineCodeEditingPluginKey.getState(view.state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;
  const selection = view.state.selection;
  const activeRange = editingState.activeRange;
  const currentRange = findInlineCodeRange(view.state, selection.from, true);

  if (
    !activeRange ||
    !currentRange ||
    editingState.isComposing ||
    !text ||
    text.includes("\n") ||
    selection.from < currentRange.from ||
    selection.to > currentRange.to
  ) {
    return false;
  }

  const codeMark = view.state.schema.marks.code;
  if (!codeMark) return false;

  const resolvedPosition = view.state.doc.resolve(selection.from);
  const marks = view.state.storedMarks ?? resolvedPosition.marks();
  const insertionMarks = marks.some((mark) => mark.type === codeMark)
    ? marks
    : [...marks, codeMark.create()];
  const transaction = view.state.tr.replaceWith(
    selection.from,
    selection.to,
    view.state.schema.text(text, insertionMarks),
  );
  const nextRange = {
    from: transaction.mapping.map(currentRange.from, -1),
    to: transaction.mapping.map(currentRange.to, 1),
  };
  transaction
    .setSelection(
      TextSelection.create(transaction.doc, selection.from + text.length),
    )
    .setMeta(inlineCodeEditingPluginKey, {
      activeRange: nextRange,
      openingBoundaryPosition: null,
      closingBoundaryPosition: null,
      isComposing: false,
      isBlurred: false,
      suppressedSelectionPosition: null,
    });
  view.dispatch(transaction);
  view.focus();
  return true;
}

function getInlineCodeEditingDecorations(state: EditorState) {
  const { selection } = state;
  const editingState =
    inlineCodeEditingPluginKey.getState(state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;
  if (editingState.suppressedSelectionPosition === selection.from) {
    return DecorationSet.empty;
  }

  const activeRange = editingState.activeRange;
  const selectionIsWithinActiveRange =
    activeRange !== null &&
    selection.from >= activeRange.from &&
    selection.to <= activeRange.to;
  const range =
    editingState.isBlurred && activeRange
      ? activeRange
      : selectionIsWithinActiveRange
        ? findInlineCodeRange(state, selection.from, true)
        : selection.empty
          ? findInlineCodeRange(state, selection.from)
          : null;
  if (!range) return DecorationSet.empty;

  const decorations: Decoration[] = [
    Decoration.inline(range.from, range.to, {
      class: editingState.isComposing
        ? `${INLINE_CODE_EDITING_CONTENT_CLASS} ${INLINE_CODE_COMPOSING_CONTENT_CLASS}`
        : INLINE_CODE_EDITING_CONTENT_CLASS,
    }),
    Decoration.inline(range.from, Math.min(range.from + 1, range.to), {
      class: INLINE_CODE_EDITING_START_CLASS,
    }),
    Decoration.inline(Math.max(range.to - 1, range.from), range.to, {
      class: INLINE_CODE_EDITING_END_CLASS,
    }),
  ];
  const createMarker = (boundary: "start" | "end") => {
    const marker = document.createElement("span");
    marker.className = `${INLINE_CODE_EDITING_MARKER_CLASS} ${INLINE_CODE_EDITING_MARKER_CLASS}--${boundary}`;
    marker.contentEditable = "false";
    marker.setAttribute("aria-hidden", "true");
    marker.textContent = "`";
    return marker;
  };
  decorations.push(
    Decoration.widget(range.from, () => createMarker("start"), {
      // 稳定 key 和空 marks 让标记始终位于 code 外侧，候选文本更新时无需重建。
      key: "inline-code-editing-marker-start",
      marks: [],
      side: -2,
    }),
    Decoration.widget(range.to, () => createMarker("end"), {
      key: "inline-code-editing-marker-end",
      marks: [],
      side: 2,
    }),
  );
  if (
    selection.empty &&
    !editingState.isComposing &&
    selection.from >= range.from &&
    selection.from <= range.to
  ) {
    const caretIsBeforeOpeningMarker =
      editingState.openingBoundaryPosition === range.from;
    const trailingCaretRange =
      selection.from === range.to
        ? findInlineCodeTrailingTextRange(state, range)
        : null;
    if (trailingCaretRange) {
      const caretIsAfterClosingMarker =
        editingState.closingBoundaryPosition === range.to;
      // 行尾位置没有下一个真实字符可承载边框；使用真实宽度的 widget，确保失焦恢复、连续输入和 Chromium 重排后仍能看到光标。
      decorations.push(
        Decoration.widget(
          range.to,
          () => {
            const caret = document.createElement("span");
            caret.className = `${INLINE_CODE_EDITING_TRAILING_CARET_CLASS}${
              caretIsAfterClosingMarker
                ? ` ${INLINE_CODE_EDITING_CLOSING_BOUNDARY_CLASS}`
                : ""
            }`;
            caret.contentEditable = "false";
            caret.setAttribute("aria-hidden", "true");
            return caret;
          },
          {
            key: `inline-code-editing-trailing-caret-${range.to}-${caretIsAfterClosingMarker}`,
            // 关闭反引号 widget 使用 side=2；虚拟关闭边界必须排在它后面。
            side: caretIsAfterClosingMarker ? 4 : -1,
          },
        ),
      );
    } else {
      // 使用有真实宽度的 widget 直接锚定 ProseMirror 选区；不要再给下一个字符加边框，避免字符包装层重排造成光标错位。
      decorations.push(
        Decoration.widget(
          selection.from,
          () => {
            const caret = document.createElement("span");
            caret.className = INLINE_CODE_EDITING_CARET_CLASS;
            caret.contentEditable = "false";
            caret.setAttribute("aria-hidden", "true");
            return caret;
          },
          {
            key: `inline-code-editing-caret-${selection.from}-${caretIsBeforeOpeningMarker}`,
            // 普通光标位于开头反引号之后；虚拟边界光标位于反引号之前。
            side: caretIsBeforeOpeningMarker ? -4 : -1,
          },
        ),
      );
    }
  }

  return DecorationSet.create(state.doc, decorations);
}

export function clearInlineCodeEditingState(editor: {
  prosemirrorView: EditorView;
}) {
  const view = editor.prosemirrorView;
  view.dispatch(
    view.state.tr.setMeta(inlineCodeEditingPluginKey, {
      ...EMPTY_INLINE_CODE_EDITING_STATE,
      suppressedSelectionPosition: view.state.selection.from,
    }),
  );
}

export function preserveInlineCodeEditingState(editor: {
  prosemirrorView: EditorView;
}) {
  const view = editor.prosemirrorView;
  const editingState =
    inlineCodeEditingPluginKey.getState(view.state) ??
    EMPTY_INLINE_CODE_EDITING_STATE;
  if (!editingState.activeRange || editingState.isBlurred) return;

  // 在外层编辑器开始处理失焦前保存行内代码范围，避免反引号和编辑光标被清理。
  view.dispatch(
    view.state.tr.setMeta(inlineCodeEditingPluginKey, {
      ...editingState,
      isBlurred: true,
    }),
  );
}

const inlineCodeEditingExtension = createExtension(({ editor }) => ({
  key: "editor-inline-code-editing",
  runsBefore: ["default"],
  prosemirrorPlugins: [
    new Plugin<InlineCodeEditingState>({
      key: inlineCodeEditingPluginKey,
      state: {
        init: () => EMPTY_INLINE_CODE_EDITING_STATE,
        apply: (transaction, editingState, oldState, newState) => {
          const nextState = transaction.getMeta(inlineCodeEditingPluginKey) as
            | InlineCodeEditingState
            | undefined;

          // 输入事务可能同时携带插件 meta；先合并显式状态，但仍继续处理文档映射，避免旧 activeRange 穿过代码边界泄漏。
          let mappedState = nextState
            ? { ...editingState, ...nextState }
            : editingState;
          if (transaction.docChanged && !nextState) {
            mappedState = editingState.activeRange
              ? {
                  activeRange: {
                    from: transaction.mapping.map(
                      editingState.activeRange.from,
                      -1,
                    ),
                    to: transaction.mapping.map(editingState.activeRange.to, 1),
                  },
                  openingBoundaryPosition:
                    editingState.openingBoundaryPosition === null
                      ? null
                      : transaction.mapping.map(
                          editingState.openingBoundaryPosition,
                          -1,
                        ),
                  closingBoundaryPosition:
                    editingState.closingBoundaryPosition === null
                      ? null
                      : transaction.mapping.map(
                          editingState.closingBoundaryPosition,
                          1,
                        ),
                  isComposing: editingState.isComposing,
                  isBlurred: editingState.isBlurred,
                  suppressedSelectionPosition: null,
                }
              : editingState.suppressedSelectionPosition !== null
                ? {
                    activeRange: null,
                    openingBoundaryPosition: null,
                    closingBoundaryPosition: null,
                    isComposing: editingState.isComposing,
                    isBlurred: editingState.isBlurred,
                    suppressedSelectionPosition: transaction.mapping.map(
                      editingState.suppressedSelectionPosition,
                    ),
                  }
                : {
                    ...EMPTY_INLINE_CODE_EDITING_STATE,
                    isComposing: editingState.isComposing,
                  };
          }
          // 候选词更新会改变文档和选区；组合输入结束前不能恢复自定义光标或切换虚拟边界。
          if (mappedState.isComposing) return mappedState;
          if (transaction.docChanged && mappedState.activeRange) {
            const currentRange = newState.selection.empty
              ? findInlineCodeRange(newState, newState.selection.from, true)
              : null;
            const positionBeforeCode =
              currentRange !== null &&
              newState.selection.from === currentRange.from
                ? newState.doc.resolve(newState.selection.from).nodeBefore
                : null;
            const positionBeforeCodeIsCodeText =
              positionBeforeCode?.isText === true &&
              positionBeforeCode.marks.some(
                (mark) => mark.type === newState.schema.marks.code,
              );
            const selectionEnteredCodeFromOutside =
              currentRange !== null &&
              newState.selection.from === currentRange.from &&
              !positionBeforeCodeIsCodeText &&
              mappedState.openingBoundaryPosition !== currentRange.from;
            if (selectionEnteredCodeFromOutside) {
              // 代码首位前插入普通文本后，选区仍停在同一个视觉边界；此时必须退出代码编辑态。
              mappedState = {
                activeRange: null,
                openingBoundaryPosition: null,
                closingBoundaryPosition: null,
                isComposing: mappedState.isComposing,
                isBlurred: mappedState.isBlurred,
                suppressedSelectionPosition: newState.selection.from,
              };
            }
          }
          const selectionChanged =
            transaction.selectionSet ||
            !oldState.selection.eq(newState.selection);
          if (!selectionChanged) return mappedState;

          // 浏览器失焦时可能异步提交一次选区事务；保留原编辑范围，避免反引号装饰在失焦瞬间被清掉。
          if (mappedState.isBlurred && mappedState.activeRange) {
            return mappedState;
          }

          const selectionWithinActiveRange =
            mappedState.activeRange !== null &&
            newState.selection.empty &&
            newState.selection.from >= mappedState.activeRange.from &&
            newState.selection.from <= mappedState.activeRange.to;
          const hasExplicitSelectionOrigin =
            transaction.getMeta("pointer") === true ||
            transaction.getMeta("uiEvent") !== undefined ||
            transaction.getMeta("inputType") !== undefined;
          if (
            mappedState.activeRange &&
            !selectionWithinActiveRange &&
            !findInlineCodeRangeForSelection(newState) &&
            !hasExplicitSelectionOrigin &&
            !editor.prosemirrorView.hasFocus()
          ) {
            // 仅在编辑器确实失焦时保留代码装饰；焦点仍在编辑器内的原生方向键应正常退出代码。
            return {
              ...mappedState,
              isBlurred: true,
            };
          }

          const wasEditingInlineCode = isInlineCodeEditingActive(oldState);
          const preservedPosition =
            mappedState.activeRange?.from ??
            mappedState.suppressedSelectionPosition;
          if (
            preservedPosition !== null &&
            (mappedState.activeRange
              ? transaction.selection.from >= mappedState.activeRange.from &&
                transaction.selection.to <= mappedState.activeRange.to
              : transaction.selection.empty &&
                transaction.selection.from === preservedPosition)
          ) {
            return mappedState;
          }

          if (wasEditingInlineCode) {
            const nextRange = findInlineCodeRangeForSelection(newState);
            if (nextRange) {
              // 选区进入或完整落在行内代码时迁移编辑范围，保留反引号与原生选中效果。
              return {
                activeRange: nextRange,
                openingBoundaryPosition: null,
                closingBoundaryPosition: null,
                isComposing: mappedState.isComposing,
                isBlurred: false,
                suppressedSelectionPosition: null,
              };
            }
          }

          return EMPTY_INLINE_CODE_EDITING_STATE;
        },
      },
      view(editorView) {
        let inlineCodeSelectionDrag: {
          active: boolean;
          anchor: number;
          inlineCode: Element;
          range: { from: number; to: number };
          openingBoundary: boolean;
          closingBoundary: boolean;
          startX: number;
          startY: number;
        } | null = null;
        let suppressNextInlineCodeClick = false;
        let compositionEndTimer: number | null = null;
        let suppressNextInlineCodeInput = false;
        let suppressNextInlineCodeInputTimer: number | null = null;

        const resetInlineCodeSelectionDrag = () => {
          inlineCodeSelectionDrag = null;
        };
        const preserveInlineCodeEditingOnBlur = (event: FocusEvent) => {
          // 编辑器表面会被挂到 document.body，不能依赖滚动容器或 contenteditable 父级接收失焦事件。
          if (!isInlineCodeEventForView(editorView, event)) {
            return;
          }
          preserveInlineCodeEditingState(editor);
        };
        const updateInlineCodeCompositionState = (isComposing: boolean) => {
          const editingState =
            inlineCodeEditingPluginKey.getState(editorView.state) ??
            EMPTY_INLINE_CODE_EDITING_STATE;
          if (editingState.isComposing === isComposing) return;

          editorView.dispatch(
            editorView.state.tr.setMeta(inlineCodeEditingPluginKey, {
              ...editingState,
              isComposing,
            }),
          );
        };
        const handleInlineCodeCompositionStart = () => {
          if (compositionEndTimer !== null) {
            window.clearTimeout(compositionEndTimer);
            compositionEndTimer = null;
          }

          const state = inlineCodeEditingPluginKey.getState(editorView.state);
          const compositionRange =
            state?.activeRange ??
            findInlineCodeRange(
              editorView.state,
              editorView.state.selection.from,
              true,
            );
          if (compositionRange) {
            // macOS 输入法会暂时保留 ProseMirror 旧 DOM；根节点状态用于立即屏蔽残留的自定义光标。
            editorView.dom.classList.add(INLINE_CODE_COMPOSING_EDITOR_CLASS);
          }
          if (
            state?.activeRange &&
            editorView.state.selection.empty &&
            ((state.closingBoundaryPosition === state.activeRange.to &&
              editorView.state.selection.from === state.activeRange.to) ||
              (state.openingBoundaryPosition === state.activeRange.from &&
                editorView.state.selection.from >= state.activeRange.from &&
                editorView.state.selection.from <= state.activeRange.from + 1))
          ) {
            // 左右虚拟边界都属于普通文本；先还原真实选区，再交给输入法，避免首字进入 code。
            const position =
              state.openingBoundaryPosition === state.activeRange.from
                ? state.activeRange.from
                : state.activeRange.to;
            const marks = (
              editorView.state.storedMarks ??
              editorView.state.selection.$from.marks()
            ).filter(
              (mark) => mark.type !== editorView.state.schema.marks.code,
            );
            editorView.dispatch(
              editorView.state.tr
                .setSelection(
                  TextSelection.create(editorView.state.doc, position),
                )
                .setStoredMarks(marks)
                .setMeta(inlineCodeEditingPluginKey, {
                  ...EMPTY_INLINE_CODE_EDITING_STATE,
                  suppressedSelectionPosition: position,
                }),
            );
          }
          // 组合态保留稳定的边界反引号，只移除自定义光标。
          updateInlineCodeCompositionState(true);
        };
        const handleInlineCodeCompositionEnd = () => {
          if (compositionEndTimer !== null) {
            window.clearTimeout(compositionEndTimer);
          }

          // ProseMirror 会在 compositionend 后延迟刷新 DOM，稍后再恢复自定义光标。
          compositionEndTimer = window.setTimeout(() => {
            compositionEndTimer = null;
            updateInlineCodeCompositionState(false);
            editorView.dom.classList.remove(INLINE_CODE_COMPOSING_EDITOR_CLASS);
          }, 30);
        };
        const handleInlineCodeMouseDown = (event: MouseEvent) => {
          suppressNextInlineCodeClick = false;
          if (event.button !== 0 || event.shiftKey || event.detail >= 2) {
            resetInlineCodeSelectionDrag();
            return;
          }

          // 一个窗口可能同时挂载多个标签页编辑器；document 捕获器必须只处理自己视图内的事件，避免隐藏标签页抢走当前选区。
          if (!isInlineCodeEventForView(editorView, event)) {
            resetInlineCodeSelectionDrag();
            return;
          }
          activeInlineCodeEditorView = editorView;

          const inlineCode = getInlineCodeFromPointerEvent(editorView, event);
          const clickedOpeningMarker =
            getInlineCodeEditingMarkerFromPointerEvent(
              event,
            )?.classList.contains(
              `${INLINE_CODE_EDITING_MARKER_CLASS}--start`,
            ) ?? false;
          const clickedOpeningBoundary =
            clickedOpeningMarker ||
            (inlineCode !== null &&
              isPointerBeforeInlineCode(inlineCode, event));
          const clickedClosingBoundary =
            inlineCode !== null && isPointerAfterInlineCode(inlineCode, event);
          const domRange = inlineCode
            ? findInlineCodeRangeFromElement(editorView, inlineCode)
            : null;
          const coordinatePosition =
            inlineCode && !clickedOpeningBoundary
              ? editorView.posAtCoords({
                  left: event.clientX,
                  top: event.clientY,
                })?.pos
              : undefined;
          const range = inlineCode
            ? (domRange ??
              (coordinatePosition === undefined
                ? null
                : findInlineCodeRange(
                    editorView.state,
                    coordinatePosition,
                    true,
                  )))
            : null;
          if (!range || !inlineCode) {
            resetInlineCodeSelectionDrag();
            return;
          }
          const contentBounds = inlineCode.getBoundingClientRect();
          const pointerPosition =
            (clickedOpeningBoundary
              ? range.from
              : (getInlineCodePointerPosition(
                  editorView,
                  inlineCode,
                  event,
                  range,
                ) ?? coordinatePosition)) ??
            (event.clientX <= (contentBounds.left + contentBounds.right) / 2
              ? range.from
              : range.to);

          inlineCodeSelectionDrag = {
            active: false,
            anchor: Math.min(range.to, Math.max(range.from, pointerPosition)),
            inlineCode,
            range,
            openingBoundary: clickedOpeningBoundary,
            closingBoundary: clickedClosingBoundary,
            startX: event.clientX,
            startY: event.clientY,
          };

          // 行内代码的整次拖选统一由 ProseMirror 接管，避免浏览器偶发进入原生文本拖放。
          // 普通点击不在这里改写选区，仍交给 handleClick 在 mouseup 后准确落光标。
          event.preventDefault();
          event.stopImmediatePropagation();
          editorView.focus();
        };
        const updateInlineCodeSelectionDrag = (event: MouseEvent) => {
          const drag = inlineCodeSelectionDrag;
          if (!drag) return false;
          if (event.type !== "mouseup" && event.buttons !== 1) {
            resetInlineCodeSelectionDrag();
            return false;
          }

          if (
            !drag.active &&
            Math.abs(event.clientX - drag.startX) <= 4 &&
            Math.abs(event.clientY - drag.startY) <= 4
          ) {
            return false;
          }

          const head =
            getInlineCodePointerPosition(
              editorView,
              drag.inlineCode,
              event,
              drag.range,
            ) ??
            editorView.posAtCoords({
              left: event.clientX,
              top: event.clientY,
            })?.pos;
          if (head === undefined) return false;

          drag.active = true;
          const selection = TextSelection.create(
            editorView.state.doc,
            drag.anchor,
            head,
          );
          const selectionIsWithinInlineCode =
            selection.from >= drag.range.from && selection.to <= drag.range.to;
          if (!selection.eq(editorView.state.selection)) {
            editorView.dispatch(
              editorView.state.tr.setSelection(selection).setMeta(
                inlineCodeEditingPluginKey,
                selectionIsWithinInlineCode
                  ? {
                      activeRange: drag.range,
                      openingBoundaryPosition: null,
                      closingBoundaryPosition: null,
                      isBlurred: false,
                      suppressedSelectionPosition: null,
                    }
                  : EMPTY_INLINE_CODE_EDITING_STATE,
              ),
            );
          }

          // 统一由 ProseMirror 更新选区，避免 Chromium 在已有选区上启动文本拖放。
          event.preventDefault();
          event.stopImmediatePropagation();
          return true;
        };
        const handleInlineCodeMouseMove = (event: MouseEvent) => {
          updateInlineCodeSelectionDrag(event);
        };
        const handleInlineCodeMouseUp = (event: MouseEvent) => {
          const drag = inlineCodeSelectionDrag;
          updateInlineCodeSelectionDrag(event);
          if (drag && !drag.active) {
            const clickedOpeningMarker =
              drag.openingBoundary ||
              (getInlineCodeEditingMarkerFromPointerEvent(
                event,
              )?.classList.contains(
                `${INLINE_CODE_EDITING_MARKER_CLASS}--start`,
              ) ??
                false);
            const pointerPosition =
              getInlineCodePointerPosition(
                editorView,
                drag.inlineCode,
                event,
                drag.range,
              ) ??
              editorView.posAtCoords({
                left: event.clientX,
                top: event.clientY,
              })?.pos;
            const cursorPosition = clickedOpeningMarker
              ? drag.range.from
              : drag.closingBoundary
                ? drag.range.to
                : Math.min(
                    drag.range.to,
                    Math.max(drag.range.from, pointerPosition ?? drag.anchor),
                  );

            // 普通点击由编辑器主动落光标；mousedown 已阻止原生选区，不能再依赖浏览器更新。
            editorView.dispatch(
              editorView.state.tr
                .setSelection(
                  TextSelection.create(editorView.state.doc, cursorPosition),
                )
                .setMeta(inlineCodeEditingPluginKey, {
                  activeRange: drag.range,
                  openingBoundaryPosition: clickedOpeningMarker
                    ? drag.range.from
                    : null,
                  closingBoundaryPosition: drag.closingBoundary
                    ? drag.range.to
                    : null,
                  isBlurred: false,
                  suppressedSelectionPosition: null,
                }),
            );
            // BlockNote 会在 pointerup 阶段基于旧选区重新打开格式菜单；光标落点完成后立即收起。
            editor
              .getExtension(FormattingToolbarExtension)
              ?.store.setState(false);
            event.preventDefault();
            event.stopImmediatePropagation();
          }

          // 点击和拖选都已经完成选区更新，屏蔽浏览器随后补发的 click。
          suppressNextInlineCodeClick = drag !== null;
          resetInlineCodeSelectionDrag();
        };
        const handleInlineCodeClick = (event: MouseEvent) => {
          if (!suppressNextInlineCodeClick) return;

          suppressNextInlineCodeClick = false;
          event.preventDefault();
          event.stopImmediatePropagation();
        };
        const handleInlineCodeDragStart = (event: DragEvent) => {
          if (!inlineCodeSelectionDrag) return;
          event.preventDefault();
        };
        const handleVerticalKeyDown = (event: KeyboardEvent) => {
          if (
            event.isComposing ||
            editorView.composing ||
            inlineCodeEditingPluginKey.getState(editorView.state)?.isComposing
          )
            return;
          const direction =
            event.key === "ArrowUp" || event.key === "Up"
              ? -1
              : event.key === "ArrowDown" || event.key === "Down"
                ? 1
                : 0;
          if (
            direction === 0 ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return;
          }

          if (!movePureInlineCodeCaret(editorView, direction)) return;

          // 捕获阶段先于编辑器默认按键插件执行，防止选区被移动到两个块之间。
          event.preventDefault();
          event.stopImmediatePropagation();
        };
        const handleInlineCodeBeforeInput = (event: InputEvent) => {
          if (
            event.inputType !== "insertText" ||
            !event.data ||
            event.isComposing
          ) {
            return;
          }

          if (!isInlineCodeKeyboardEventForView(editorView, event)) return;

          const handled =
            insertInlineCodeBoundaryText(editorView, event.data) ||
            insertInlineCodeEditingText(editorView, event.data);
          if (!handled) return;

          // 在 beforeinput 阶段消费边界输入，并屏蔽同一输入操作随后触发的 DOM 重读。
          suppressNextInlineCodeInput = true;
          if (suppressNextInlineCodeInputTimer !== null) {
            window.clearTimeout(suppressNextInlineCodeInputTimer);
          }
          suppressNextInlineCodeInputTimer = window.setTimeout(() => {
            suppressNextInlineCodeInput = false;
            suppressNextInlineCodeInputTimer = null;
          }, 0);
          event.preventDefault();
          event.stopImmediatePropagation();
        };
        const handleInlineCodeInput = (event: Event) => {
          if (!suppressNextInlineCodeInput) return;

          if (!isInlineCodeKeyboardEventForView(editorView, event)) return;

          suppressNextInlineCodeInput = false;
          if (suppressNextInlineCodeInputTimer !== null) {
            window.clearTimeout(suppressNextInlineCodeInputTimer);
            suppressNextInlineCodeInputTimer = null;
          }
          event.preventDefault();
          event.stopImmediatePropagation();
        };
        const handleHorizontalKeyDown = (event: KeyboardEvent) => {
          if (
            event.isComposing ||
            editorView.composing ||
            inlineCodeEditingPluginKey.getState(editorView.state)?.isComposing
          )
            return;
          // 反引号和自定义光标是 contentEditable=false 的 widget；它们可能让事件目标脱离编辑器根节点。
          // 某些 Chromium 路径会把 widget 上的方向键事件目标报告为 document/body；只允许最近交互的编辑器接管。
          if (!isInlineCodeKeyboardEventForView(editorView, event)) return;

          const navigation = getInlineCodeHorizontalNavigation(event);
          if (!navigation) return;

          const handled =
            navigation.boundary !== null
              ? moveInlineCodeCaretToBoundary(editorView, navigation.boundary)
              : moveInlineCodeCaretHorizontally(
                  editorView,
                  navigation.direction,
                );
          if (!handled) {
            return;
          }

          // 捕获阶段先于编辑器默认按键插件执行，避免装饰 widget 把首位光标移动到相邻块。
          event.preventDefault();
          event.stopImmediatePropagation();
        };

        document.addEventListener("mousedown", handleInlineCodeMouseDown, true);
        editorView.dom.addEventListener(
          "dragstart",
          handleInlineCodeDragStart,
          true,
        );
        editorView.dom.addEventListener("click", handleInlineCodeClick, true);
        document.addEventListener(
          "blur",
          preserveInlineCodeEditingOnBlur,
          true,
        );
        document.addEventListener(
          "focusout",
          preserveInlineCodeEditingOnBlur,
          true,
        );
        editorView.dom.addEventListener(
          "compositionstart",
          handleInlineCodeCompositionStart,
          true,
        );
        editorView.dom.addEventListener(
          "compositionend",
          handleInlineCodeCompositionEnd,
          true,
        );
        editorView.dom.addEventListener("keydown", handleVerticalKeyDown, true);
        document.addEventListener(
          "beforeinput",
          handleInlineCodeBeforeInput,
          true,
        );
        document.addEventListener("input", handleInlineCodeInput, true);
        window.addEventListener("keydown", handleHorizontalKeyDown, true);
        document.addEventListener("mousemove", handleInlineCodeMouseMove, true);
        document.addEventListener("mouseup", handleInlineCodeMouseUp, true);
        window.addEventListener("blur", resetInlineCodeSelectionDrag);
        return {
          destroy() {
            editorView.dom.classList.remove(INLINE_CODE_COMPOSING_EDITOR_CLASS);
            document.removeEventListener(
              "mousedown",
              handleInlineCodeMouseDown,
              true,
            );
            editorView.dom.removeEventListener(
              "dragstart",
              handleInlineCodeDragStart,
              true,
            );
            editorView.dom.removeEventListener(
              "click",
              handleInlineCodeClick,
              true,
            );
            document.removeEventListener(
              "blur",
              preserveInlineCodeEditingOnBlur,
              true,
            );
            document.removeEventListener(
              "focusout",
              preserveInlineCodeEditingOnBlur,
              true,
            );
            editorView.dom.removeEventListener(
              "compositionstart",
              handleInlineCodeCompositionStart,
              true,
            );
            editorView.dom.removeEventListener(
              "compositionend",
              handleInlineCodeCompositionEnd,
              true,
            );
            editorView.dom.removeEventListener(
              "keydown",
              handleVerticalKeyDown,
              true,
            );
            document.removeEventListener(
              "beforeinput",
              handleInlineCodeBeforeInput,
              true,
            );
            document.removeEventListener("input", handleInlineCodeInput, true);
            window.removeEventListener(
              "keydown",
              handleHorizontalKeyDown,
              true,
            );
            document.removeEventListener(
              "mousemove",
              handleInlineCodeMouseMove,
              true,
            );
            document.removeEventListener(
              "mouseup",
              handleInlineCodeMouseUp,
              true,
            );
            window.removeEventListener("blur", resetInlineCodeSelectionDrag);
            if (compositionEndTimer !== null) {
              window.clearTimeout(compositionEndTimer);
            }
            if (suppressNextInlineCodeInputTimer !== null) {
              window.clearTimeout(suppressNextInlineCodeInputTimer);
            }
            if (activeInlineCodeEditorView === editorView) {
              activeInlineCodeEditorView = null;
            }
          },
        };
      },
      props: {
        decorations: getInlineCodeEditingDecorations,
        handleKeyDown(view, event) {
          if (
            event.isComposing ||
            view.composing ||
            inlineCodeEditingPluginKey.getState(view.state)?.isComposing
          )
            return false;
          const navigation = getInlineCodeHorizontalNavigation(event);
          if (!navigation) return false;

          const handled =
            navigation.boundary !== null
              ? moveInlineCodeCaretToBoundary(view, navigation.boundary)
              : moveInlineCodeCaretHorizontally(view, navigation.direction);
          if (!handled) return false;

          event.preventDefault();
          return true;
        },
        handleTextInput(view, from, to, text) {
          if (from !== to || from !== view.state.selection.from) return false;

          return (
            insertInlineCodeBoundaryText(view, text) ||
            insertInlineCodeEditingText(view, text)
          );
        },
        handleClick(view, position, event) {
          if (event.button !== 0) return false;

          const inlineCode = getInlineCodeFromPointerEvent(view, event);
          const activeRange = inlineCode
            ? (findInlineCodeRangeFromElement(view, inlineCode) ??
              findInlineCodeRange(view.state, position, true))
            : null;
          // 只记录真实点击目标，不改写浏览器已经确定的原生选区。
          view.dispatch(
            view.state.tr.setMeta(
              inlineCodeEditingPluginKey,
              activeRange
                ? {
                    activeRange,
                    openingBoundaryPosition:
                      (event.target instanceof Element &&
                        event.target.closest(
                          `.${INLINE_CODE_EDITING_MARKER_CLASS}--start`,
                        )) ||
                      (inlineCode !== null &&
                        isPointerBeforeInlineCode(inlineCode, event))
                        ? activeRange.from
                        : null,
                    closingBoundaryPosition:
                      inlineCode && isPointerAfterInlineCode(inlineCode, event)
                        ? activeRange.to
                        : null,
                    isBlurred: false,
                    suppressedSelectionPosition: null,
                  }
                : {
                    activeRange: null,
                    openingBoundaryPosition: null,
                    closingBoundaryPosition: null,
                    suppressedSelectionPosition: position,
                  },
            ),
          );

          return false;
        },
        handleDOMEvents: {
          dblclick(view, event) {
            const inlineCode = getInlineCodeFromPointerEvent(view, event);
            const range =
              inlineCode && findInlineCodeRangeFromElement(view, inlineCode);
            if (!range || !inlineCode) return false;
            const position =
              getInlineCodePointerPosition(view, inlineCode, event, range) ??
              view.posAtCoords({ left: event.clientX, top: event.clientY })
                ?.pos;
            if (position === undefined) return false;
            const text = view.state.doc.textBetween(range.from, range.to);
            const word = inlineCodeWordSegmenter
              .segment(text)
              .containing(
                Math.min(text.length - 1, Math.max(0, position - range.from)),
              );
            if (!word) return false;
            // 光标 widget 会拆开原生单词选区；按整段代码的单词边界恢复双击选择。
            view.dispatch(
              view.state.tr
                .setSelection(
                  TextSelection.create(
                    view.state.doc,
                    range.from + word.index,
                    range.from + word.index + word.segment.length,
                  ),
                )
                .setMeta(inlineCodeEditingPluginKey, {
                  activeRange: range,
                  openingBoundaryPosition: null,
                  closingBoundaryPosition: null,
                  suppressedSelectionPosition: null,
                  isBlurred: false,
                }),
            );
            event.preventDefault();
            return true;
          },
          focus(view) {
            activeInlineCodeEditorView = view;
            const editingState =
              inlineCodeEditingPluginKey.getState(view.state) ??
              EMPTY_INLINE_CODE_EDITING_STATE;
            if (editingState.isBlurred) {
              const range = findInlineCodeRangeForSelection(view.state);
              view.dispatch(
                view.state.tr.setMeta(inlineCodeEditingPluginKey, {
                  ...editingState,
                  activeRange: range,
                  openingBoundaryPosition: range
                    ? editingState.openingBoundaryPosition
                    : null,
                  closingBoundaryPosition: range
                    ? editingState.closingBoundaryPosition
                    : null,
                  isBlurred: false,
                  suppressedSelectionPosition: range
                    ? null
                    : view.state.selection.from,
                }),
              );
            }
            restoreInlineCodeEditingOnFocus(view);
            return false;
          },
          // 失焦不清理 activeRange；记录失焦状态，拦截浏览器异步选区事务对编辑态的清理。
          blur(view) {
            const editingState =
              inlineCodeEditingPluginKey.getState(view.state) ??
              EMPTY_INLINE_CODE_EDITING_STATE;
            if (!editingState.activeRange || editingState.isBlurred) {
              return false;
            }
            view.dispatch(
              view.state.tr.setMeta(inlineCodeEditingPluginKey, {
                ...editingState,
                isBlurred: true,
              }),
            );
            return false;
          },
        },
      },
    }),
  ],
}));

const inlineCodeBackspaceExtension = createExtension({
  key: "editor-inline-code-backspace",
  runsBefore: ["default"],
  keyboardShortcuts: {
    Backspace: ({ editor }) =>
      editor.transact((tr) => {
        const { selection } = tr;
        const codeMark = tr.doc.type.schema.marks.code;
        const nodeBefore = selection.$from.nodeBefore;
        if (
          !selection.empty ||
          !nodeBefore?.isText ||
          !nodeBefore.text ||
          !nodeBefore.marks.some((mark) => mark.type === codeMark)
        ) {
          return false;
        }

        const previousCharacter = inlineCodeGraphemeSegmenter
          .segment(nodeBefore.text)
          .containing(nodeBefore.text.length - 1)?.segment;
        if (!previousCharacter) return false;

        // 使用原生文档位置删除代码内容，不把反引号序列化回编辑器。
        tr.delete(
          selection.from - previousCharacter.length,
          selection.from,
        ).scrollIntoView();
        return true;
      }),
  },
});

const LIST_BLOCK_TYPES = new Set([
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
]);

const listHistoryBoundaryExtension = createExtension({
  key: "editor-list-history-boundary",
  runsBefore: ["default"],
  keyboardShortcuts: {
    Enter: ({ editor }) => {
      const { block } = editor.getTextCursorPosition();
      if (!LIST_BLOCK_TYPES.has(block.type)) return false;

      editor.transact((tr) => {
        // 当前列表项到此结束，下一项内容需要形成独立撤销单元。
        closeHistory(tr);
      });

      return false;
    },
  },
});

const fullDocumentClearExtension = createExtension({
  key: "editor-full-document-clear",
  runsBefore: ["default"],
  keyboardShortcuts: {
    Backspace: ({ editor }) => {
      if (!(editor.prosemirrorState.selection instanceof AllSelection)) {
        return false;
      }

      // 全文选中时统一替换为一个空段落，让光标回到折叠状态并隐藏格式工具栏。
      const { insertedBlocks } = editor.replaceBlocks(editor.document, [
        { type: "paragraph", content: "" },
      ]);
      editor.setTextCursorPosition(insertedBlocks[0].id, "start");
      return true;
    },
    Delete: ({ editor }) => {
      if (!(editor.prosemirrorState.selection instanceof AllSelection)) {
        return false;
      }

      // Delete 与 Backspace 保持一致，避免不同删除键留下不同的编辑器状态。
      const { insertedBlocks } = editor.replaceBlocks(editor.document, [
        { type: "paragraph", content: "" },
      ]);
      editor.setTextCursorPosition(insertedBlocks[0].id, "start");
      return true;
    },
  },
});

function normalizeBlockBoundaryTextSelection(state: EditorState) {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return null;
  if (
    selection.$anchor.parent.inlineContent &&
    selection.$head.parent.inlineContent
  ) {
    return null;
  }

  // 块删除或拖拽映射可能把 TextSelection 暂时留在 blockGroup 边界；就近恢复为合法文本选区。
  const normalizedSelection = TextSelection.between(
    selection.$anchor,
    selection.$head,
  );
  return normalizedSelection.eq(selection) ? null : normalizedSelection;
}

const blockBoundarySelectionNormalizerExtension = createExtension({
  key: "editor-block-boundary-selection-normalizer",
  prosemirrorPlugins: [
    new Plugin({
      appendTransaction(_transactions, _oldState, newState) {
        const normalizedSelection =
          normalizeBlockBoundaryTextSelection(newState);
        if (!normalizedSelection) return null;

        return newState.tr
          .setSelection(normalizedSelection)
          .setMeta("addToHistory", false);
      },
    }),
  ],
});

const baseCodeBlockSpec = createCodeBlockSpec(codeBlockOptions);

function stripModKeyboardShortcuts<T extends object>(extension: T): T {
  const keyboardShortcuts = (
    extension as {
      keyboardShortcuts?: Record<string, unknown>;
    }
  ).keyboardShortcuts;
  if (!keyboardShortcuts) return extension;

  const filteredShortcuts = Object.fromEntries(
    Object.entries(keyboardShortcuts).filter(
      ([shortcut]) => !shortcut.startsWith("Mod-"),
    ),
  );

  return {
    ...extension,
    keyboardShortcuts: filteredShortcuts,
  } as T;
}

type BlockExtensionFactory = NonNullable<
  typeof defaultBlockSpecs.paragraph.extensions
>[number];

function stripModShortcutsFromExtensions(
  extensions: readonly BlockExtensionFactory[] | undefined,
) {
  return (extensions ?? []).map((extensionFactory) =>
    createExtension(({ editor }) => {
      const extension =
        typeof extensionFactory === "function"
          ? extensionFactory({ editor })
          : extensionFactory;
      const filtered = stripModKeyboardShortcuts(extension);
      if (filtered.key !== "numbered-list-item-shortcuts") return filtered;
      // 保留依赖提供的输入规则和键盘命令，只替换忽略零起点的编号装饰。
      return {
        ...filtered,
        prosemirrorPlugins: filtered.prosemirrorPlugins?.map((plugin) =>
          plugin.key.startsWith("numbered-list-indexing-decorations$")
            ? createNumberedListIndexPlugin()
            : plugin,
        ),
      };
    })(),
  );
}

const editorCodeBlockExtensions = [
  ...(baseCodeBlockSpec.extensions?.filter(
    (extension) =>
      (extension as { key?: string }).key !== "code-block-highlighter",
  ) ?? []),
  createExtension({
    key: "editor-code-block-backspace",
    keyboardShortcuts: {
      Backspace: ({ editor }) => {
        return editor.transact((tr) => {
          const { block } = editor.getTextCursorPosition();
          if (block.type !== "codeBlock") return false;
          if (tr.selection.$from.parent.textContent) return false;

          // CodeMirror 没有接住事件时，外层仍需能删除空代码块，避免留下 ```language 的壳。
          editor.removeBlocks([block]);

          return true;
        });
      },
    },
  }),
];

const editorCodeBlockImplementation: typeof baseCodeBlockSpec.implementation = {
  ...baseCodeBlockSpec.implementation,
  meta: {
    ...baseCodeBlockSpec.implementation.meta,
  },
  render: createEditorCodeBlockNodeView,
  toExternalHTML: createEditorCodeBlockExternalHTML,
};
const editorCodeBlockSpec = createBlockSpec(
  createCodeBlockConfig(codeBlockOptions),
  editorCodeBlockImplementation,
  editorCodeBlockExtensions,
)();

function collectParagraphTextsFromPasteNode(
  node: ProseMirrorNode,
  texts: string[],
) {
  if (node.type.name === "blockContainer") {
    const blockContent = node.firstChild;
    if (blockContent?.type.name !== "paragraph") return false;

    texts.push(blockContent.textContent);
    return true;
  }

  if (node.type.name !== "blockGroup") return false;

  let isPlainParagraphGroup = true;
  node.forEach((child) => {
    if (!collectParagraphTextsFromPasteNode(child, texts)) {
      isPlainParagraphGroup = false;
    }
  });

  return isPlainParagraphGroup;
}

function getPlainParagraphTextsFromPasteSlice(slice: Slice): string[] | null {
  const texts: string[] = [];
  let isPlainParagraphSlice = true;

  slice.content.forEach((node) => {
    if (!collectParagraphTextsFromPasteNode(node, texts)) {
      isPlainParagraphSlice = false;
    }
  });

  return isPlainParagraphSlice ? texts : null;
}

function getQuoteListPasteContent(slice: Slice) {
  const paragraphTexts = getPlainParagraphTextsFromPasteSlice(slice);
  if (!paragraphTexts) return null;

  const nonEmptyLines = paragraphTexts
    .map((text) => text.trim())
    .filter(Boolean);
  const listStart = nonEmptyLines.findIndex((line) =>
    /^[-+*]\s+(.+)$/u.test(line),
  );
  if (listStart === -1) return null;

  const listLines = nonEmptyLines.slice(listStart);
  if (listLines.length < 2) return null;

  const blocks = listLines.map((line) => {
    const match = line.match(/^[-+*]\s+(.+)$/u);
    if (!match) return null;

    return {
      type: "bulletListItem" as const,
      content: match[1],
    };
  });

  if (!blocks.every((block) => block !== null)) return null;

  return {
    blocks,
    leadText: nonEmptyLines.slice(0, listStart).join("\n"),
  };
}

function getPlainBulletListPasteBlocks(slice: Slice) {
  const quoteContent = getQuoteListPasteContent(slice);
  if (!quoteContent || quoteContent.leadText) return null;
  return quoteContent.blocks;
}

const plainBulletListPasteExtension = createExtension(({ editor }) => ({
  key: "editor-plain-bullet-list-paste",
  prosemirrorPlugins: [
    new Plugin({
      props: {
        handlePaste(_view, event, slice) {
          const blocks = getPlainBulletListPasteBlocks(slice);
          if (!blocks) return false;

          const { block } = editor.getTextCursorPosition();
          const isEmptyInlineBlock = getInlineContentText(block.content) === "";

          // 纯文本粘贴的 Markdown 列表应进入块结构，避免 * 作为普通正文残留。
          if (isEmptyInlineBlock) {
            editor.replaceBlocks([block], blocks);
          } else {
            editor.insertBlocks(blocks, block, "after");
          }
          event.preventDefault();
          return true;
        },
      },
    }),
  ],
}));

function getInlineContentText(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((item) => {
      if (!item || typeof item !== "object") return "";
      const text = (item as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function appendPlainTextToInlineContent(content: unknown, text: string) {
  if (!text) return content;
  if (!Array.isArray(content) || content.length === 0) return text;

  return [
    ...content,
    {
      type: "text" as const,
      text: `\n${text}`,
      styles: {},
    },
  ];
}

// 通过 >  输入规则创建出的空引用块，现在按 Backspace 会直接回退成空的普通段落，不再残留 > 触发文本
function isEmptyQuoteBackspaceContent(content: unknown) {
  // 链接文字保存在子节点中，不能被当成输入规则留下的空引用或单个大于号。
  if (Array.isArray(content) && content.some((item) => item?.type === "link"))
    return false;
  const text = getInlineContentText(content).trim();

  return text === "" || text === ">";
}

const baseQuoteBlockSpec = createQuoteBlockSpec();

const editorQuoteBlockSpec = {
  ...baseQuoteBlockSpec,
  config: {
    ...baseQuoteBlockSpec.config,
    meta: {
      // 引用块内按 Enter 继续换行，保持光标留在同一个引用块中。
      hardBreakShortcut: "enter" as const,
    },
  },
  extensions: [
    ...stripModShortcutsFromExtensions(baseQuoteBlockSpec.extensions),
    createExtension(({ editor }) => ({
      key: "editor-quote-side-menu-parent",
      mount() {
        const sideMenu = editor.getExtension(SideMenuExtension);
        const store = sideMenu?.store;
        if (!store) return;

        return store.subscribe(({ currentVal }) => {
          if (!currentVal) return;

          let parent = editor.getParentBlock(currentVal.block);
          while (parent && parent.type !== "quote") {
            parent = editor.getParentBlock(parent);
          }
          if (!parent || parent.id === currentVal.block.id) return;

          // 引用子块命中 SideMenu 时统一提升到外层引用，确保显示位置和拖拽对象一致。
          store.setState({ ...currentVal, block: parent });
        });
      },
    }))(),
    createExtension({
      key: "editor-quote-enter",
      runsBefore: ["default"],
      keyboardShortcuts: {
        Backspace: ({ editor }) => {
          const { block } = editor.getTextCursorPosition();
          const { selection } = editor.prosemirrorState;

          if (block.type !== "quote") return false;
          if (!selection.empty) return false;
          if (!isEmptyQuoteBackspaceContent(block.content)) return false;

          // 空引用块回退为普通段落，同时丢弃输入规则残留的 > 触发文本。
          editor.updateBlock(block, {
            type: "paragraph",
            content: "",
            props: {},
          });

          return true;
        },
        Enter: ({ editor }) => {
          return editor.transact((tr) => {
            const { block } = editor.getTextCursorPosition();
            const { selection } = tr;
            const nodeBefore = selection.$from.nodeBefore;

            if (block.type !== "quote") return false;
            if (!selection.empty) return false;
            if (
              selection.$from.parentOffset !==
              selection.$from.parent.content.size
            ) {
              return false;
            }
            if (nodeBefore?.type.name !== "hardBreak") return false;

            // 空引用行上再次按 Enter 时，移除末尾换行并切到引用块后的普通段落。
            tr.delete(selection.from - nodeBefore.nodeSize, selection.from);
            const [insertedBlock] = insertBlocks<
              typeof editorSchema.blockSchema,
              typeof editorSchema.inlineContentSchema,
              typeof editorSchema.styleSchema
            >(tr, [{ type: "paragraph", content: "" }], block, "after");
            const insertedNode = getNodeById(insertedBlock.id, tr.doc);
            if (insertedNode) {
              const insertedInfo = getBlockInfo(insertedNode);
              if (insertedInfo.isBlockContainer) {
                tr.setSelection(
                  TextSelection.create(
                    tr.doc,
                    insertedInfo.blockContent.beforePos + 1,
                  ),
                );
              }
            }
            tr.scrollIntoView();

            return true;
          });
        },
      },
    }),
    createExtension(({ editor }) => ({
      key: "editor-quote-list-input",
      runsBefore: ["default", "bullet-list-item-shortcuts"],
      inputRules: [
        {
          find: /(?:^|\ufffc)\s?[-+*]\s$/,
          replace() {
            const { block } = editor.getTextCursorPosition();
            if (block.type !== "quote") return;

            // 与默认列表规则在同一输入规则链中抢先命中，直接把列表项放进引用子块。
            return {
              type: "quote",
              props: block.props,
              children: [
                ...block.children,
                { type: "bulletListItem", content: "" },
              ],
            };
          },
        },
      ],
      prosemirrorPlugins: [
        new Plugin({
          key: quoteListInputPluginKey,
          props: {
            handlePaste(_view, event, slice) {
              const pasteContent = getQuoteListPasteContent(slice);
              if (!pasteContent) return false;

              const { block } = editor.getTextCursorPosition();
              if (block.type !== "quote") return false;

              // 引用内粘贴的列表保持为引用子块，避免被默认粘贴逻辑拆成同级块。
              editor.replaceBlocks(
                [block],
                [
                  {
                    id: block.id,
                    type: "quote",
                    content: appendPlainTextToInlineContent(
                      block.content,
                      pasteContent.leadText,
                    ) as typeof block.content,
                    props: block.props,
                    children: [...block.children, ...pasteContent.blocks],
                  },
                ],
              );
              event.preventDefault();

              return true;
            },
            handleTextInput(view, from, to, text) {
              if (text !== " " || from !== to) return false;

              const { block } = editor.getTextCursorPosition();
              const { selection } = view.state;
              if (block.type !== "quote") return false;
              if (
                selection.$from.parentOffset !==
                selection.$from.parent.content.size
              ) {
                return false;
              }

              const marker = getInlineContentText(block.content).match(
                /(?:^|\n)[-+*]$/u,
              )?.[0];
              if (!marker) return false;

              const tr = view.state.tr.delete(from - marker.length, from);
              const quoteNode = getNodeById(block.id, tr.doc);
              if (!quoteNode) return false;
              const quote = nodeToBlock<
                typeof editorSchema.blockSchema,
                typeof editorSchema.inlineContentSchema,
                typeof editorSchema.styleSchema
              >(quoteNode.node, tr.doc.type.schema);

              // Chromium 的文本输入路径可能先经过独立插件；默认规则被拦截后在这里完成同样的子块转换。
              updateBlockTr<
                typeof editorSchema.blockSchema,
                typeof editorSchema.inlineContentSchema,
                typeof editorSchema.styleSchema
              >(tr, quoteNode.posBeforeNode, {
                children: [
                  ...quote.children,
                  { type: "bulletListItem", content: "" },
                ],
              });

              const updatedQuoteNode = getNodeById(block.id, tr.doc);
              if (!updatedQuoteNode) return false;
              const updatedQuote = nodeToBlock(
                updatedQuoteNode.node,
                tr.doc.type.schema,
              );
              const child = updatedQuote.children.at(-1);
              const childNode = child && getNodeById(child.id, tr.doc);
              if (childNode) {
                const childInfo = getBlockInfo(childNode);
                if (childInfo.isBlockContainer) {
                  tr.setSelection(
                    TextSelection.create(
                      tr.doc,
                      childInfo.blockContent.beforePos + 1,
                    ),
                  );
                }
              }

              view.dispatch(tr.scrollIntoView());
              return true;
            },
          },
          appendTransaction(transactions, oldState, newState) {
            if (!transactions.some((transaction) => transaction.docChanged)) {
              return null;
            }

            const { ranges, mapping } =
              collectTransactionChangedRanges(transactions);
            const candidates = new Map<number, ProseMirrorNode>();
            const collectQuote = (node: ProseMirrorNode, position: number) => {
              if (
                node.type.name === "blockContainer" &&
                node.firstChild?.type.name === "quote"
              ) {
                candidates.set(position, node);
              }
            };
            for (const { from, to } of ranges) {
              // nodesBetween 不会返回范围起点的祖先；引用子列表中的输入也要检查所属引用。
              const $from = newState.doc.resolve(from);
              for (let depth = 1; depth <= $from.depth; depth++) {
                collectQuote($from.node(depth), $from.before(depth));
              }
              newState.doc.nodesBetween(from, to, collectQuote);
            }

            let insertedChildId: string | null = null;
            const inverseMapping = mapping.invert();
            for (const [position, node] of candidates) {
              const previous = oldState.doc.nodeAt(
                inverseMapping.map(position, 1),
              );
              if (
                previous?.attrs.id !== node.attrs.id ||
                previous?.firstChild?.type.name !== "quote"
              )
                continue;
              const oldChildren =
                previous.lastChild?.type.name === "blockGroup"
                  ? previous.lastChild
                  : null;
              const nextChildren =
                node.lastChild?.type.name === "blockGroup"
                  ? node.lastChild
                  : null;
              if (
                !nextChildren ||
                nextChildren.childCount !== (oldChildren?.childCount ?? 0) + 1
              )
                continue;
              const child = nextChildren.lastChild;
              if (child?.firstChild?.type.name !== "bulletListItem") continue;
              // 直接比较修改引用的子块结构，避免每次输入为所有引用全文查找并转换 BlockNote 对象。
              insertedChildId = child.attrs.id as string;
              break;
            }
            if (!insertedChildId) return null;

            const tr = newState.tr;
            const childNode = getNodeById(insertedChildId, tr.doc);
            if (childNode) {
              const childInfo = getBlockInfo(childNode);
              if (childInfo.isBlockContainer) {
                tr.setSelection(
                  TextSelection.create(
                    tr.doc,
                    childInfo.blockContent.beforePos + 1,
                  ),
                );
              }
            }

            return tr;
          },
        }),
      ],
    }))(),
  ],
};

const contextAwareBulletListItemExtensions = (
  defaultBlockSpecs.bulletListItem.extensions ?? []
).map((extensionFactory) =>
  createExtension(({ editor }) => {
    const extension =
      typeof extensionFactory === "function"
        ? extensionFactory({ editor })
        : extensionFactory;
    const strippedExtension = stripModKeyboardShortcuts(extension);
    if (extension.key !== "bullet-list-item-shortcuts")
      return strippedExtension;

    return {
      ...strippedExtension,
      inputRules: strippedExtension.inputRules?.map((inputRule) => ({
        ...inputRule,
        replace(props) {
          const { block } = props.editor.getTextCursorPosition();
          // 已有列表项中的短横线是正文，不应再次触发列表类型转换。
          if (block.type === "quote" || LIST_BLOCK_TYPES.has(block.type)) {
            return;
          }
          return inputRule.replace(props);
        },
      })),
    };
  })(),
);

const editorBulletListItemSpec = {
  ...defaultBlockSpecs.bulletListItem,
  extensions: [
    ...contextAwareBulletListItemExtensions,
    listHistoryBoundaryExtension,
    plainBulletListPasteExtension(),
  ],
};

const editorHeadingSpec = {
  ...defaultBlockSpecs.heading,
  extensions: stripModShortcutsFromExtensions(
    defaultBlockSpecs.heading.extensions,
  ),
};

const editorNumberedListItemSpec = {
  ...defaultBlockSpecs.numberedListItem,
  extensions: stripModShortcutsFromExtensions(
    defaultBlockSpecs.numberedListItem.extensions,
  ),
};

const editorToggleListItemSpec = {
  ...defaultBlockSpecs.toggleListItem,
  extensions: stripModShortcutsFromExtensions(
    defaultBlockSpecs.toggleListItem.extensions,
  ),
};

const editorCheckListItemSpec = {
  ...defaultBlockSpecs.checkListItem,
  extensions: stripModShortcutsFromExtensions(
    defaultBlockSpecs.checkListItem.extensions,
  ),
};

const editorParagraphProps = {
  ...defaultBlockSpecs.paragraph.config.propSchema,
  // 列表续行和独立子段落都由 paragraph 承载，需单独记录语法边界。
  listParagraph: { default: undefined, type: "boolean" as const },
};
const editorParagraphSpec = createBlockSpec<
  "paragraph",
  typeof editorParagraphProps,
  "inline"
>(
  { type: "paragraph", content: "inline", propSchema: editorParagraphProps },
  {
    meta: defaultBlockSpecs.paragraph.implementation.meta,
    runsBefore: defaultBlockSpecs.paragraph.implementation.runsBefore,
    parse(element) {
      if (element.tagName !== "P" || !element.textContent?.trim())
        return undefined;
      return parseDefaultProps(element);
    },
    render() {
      const dom = document.createElement("p");
      return { dom, contentDOM: dom };
    },
    toExternalHTML(block) {
      const dom = document.createElement("p");
      addDefaultPropsExternalHTML(block.props, dom);
      return { dom, contentDOM: dom };
    },
  },
  [
    ...stripModShortcutsFromExtensions(defaultBlockSpecs.paragraph.extensions),
    blockBoundarySelectionNormalizerExtension,
    fullDocumentClearExtension,
    inlineCodeBackspaceExtension,
    inlineCodeEditingExtension(),
    inlineCodeNormalizerExtension,
  ],
)();

const editorTableSpec = {
  ...defaultBlockSpecs.table,
  extensions: [
    ...(defaultBlockSpecs.table.extensions ?? []),
    editorMarkdownTableAlignmentExtension,
  ],
};

export const editorBlockSpecs = {
  ...defaultBlockSpecs,
  bulletListItem: editorBulletListItemSpec,
  checkListItem: editorCheckListItemSpec,
  codeBlock: editorCodeBlockSpec,
  heading: editorHeadingSpec,
  numberedListItem: editorNumberedListItemSpec,
  paragraph: editorParagraphSpec,
  quote: editorQuoteBlockSpec,
  table: editorTableSpec,
  toggleListItem: editorToggleListItemSpec,
};

export const editorStyleSpecs = {
  ...defaultStyleSpecs,
  code: editorInlineCodeStyleSpec,
  // 解析后仍是纯文本的反引号必须保留字面语义，不能被输入兜底转换再次解释。
  literalBacktick: createStyleSpecFromTipTapMark(
    TiptapMark.create({
      name: "literalBacktick",
      inclusive: false,
      parseHTML: () => [{ tag: "span[data-literal-backtick]" }],
      renderHTML: () => ["span", { "data-literal-backtick": "true" }, 0],
    }),
    "boolean",
  ),
};

export const editorSchema = BlockNoteSchema.create({
  blockSpecs: editorBlockSpecs,
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    inlineImage: inlineImageSpec,
  },
  styleSpecs: editorStyleSpecs,
});
