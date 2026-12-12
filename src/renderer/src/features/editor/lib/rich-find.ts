import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { closeHistory, undo } from "@tiptap/pm/history";
import { EditorView as CodeMirrorView } from "@codemirror/view";
import { foldedRanges } from "@codemirror/language";
import { revealEditorCodeMatch } from "./editor-code-viewport";
import type { RichEditor } from "./editor-types";
import { createTextMatcher, type FindTextOptions } from "./find-in-file";

export interface RichMatch {
  from: number;
  to: number;
  codePos?: number;
}

// 同一段内可以跨加粗、链接等 mark。跳过链接地址、语言按钮和不可编辑的原子节点。
export function findRichMatches(
  doc: ProseMirrorNode,
  query: string,
  options: FindTextOptions,
) {
  const matches: RichMatch[] = [];
  // 每次查询只编译一次，输入未完成的正则时不遍历整篇文档。
  const matchText = createTextMatcher(query, options);
  if (!matchText) return matches;
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return;
    const codePos = block.type.name === "codeBlock" ? pos : undefined;
    let text = "";
    let start = 0;
    const flush = () => {
      if (!text) return;
      for (const match of matchText(text)) {
        matches.push({
          from: start + match.start,
          to: start + match.end,
          codePos,
        });
      }
      text = "";
    };
    block.forEach((node, offset) => {
      if (!node.isText) return flush();
      if (!text) start = pos + 1 + offset;
      text += node.text;
    });
    flush();
    return false;
  });
  return matches;
}

export function revealCodeHit(view: EditorView, match: RichMatch) {
  if (match.codePos === undefined || view.isDestroyed) return;
  const block = view.nodeDOM(match.codePos);
  if (!(block instanceof HTMLElement)) return;
  const start = match.codePos + 1;
  revealEditorCodeMatch(block, match.from - start, match.to - start);
}

export function richMatchRange(view: EditorView, match: RichMatch) {
  if (view.isDestroyed || match.to > view.state.doc.content.size) return;
  let surface: EditorView | CodeMirrorView = view;
  let base = 0;
  if (match.codePos !== undefined) {
    const block = view.nodeDOM(match.codePos);
    if (!(block instanceof HTMLElement)) return;
    const dom = block.querySelector<HTMLElement>(".cm-editor");
    const cm = dom && CodeMirrorView.findFromDOM(dom);
    if (!cm) return;
    base = match.codePos + 1;
    // 不给折叠占位符和虚拟行绘制命中，滚动到对应行后再按当前 DOM 取坐标。
    if (
      match.from - base < cm.viewport.from ||
      match.to - base > cm.viewport.to
    )
      return;
    let hidden = false;
    foldedRanges(cm.state).between(
      match.from - base,
      match.to - base,
      (from, to) => {
        if (from < match.to - base && to > match.from - base) hidden = true;
      },
    );
    if (hidden) return;
    surface = cm;
  }
  const start = surface.domAtPos(match.from - base, 1);
  const end = surface.domAtPos(match.to - base, -1);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range.collapsed ? undefined : range;
}

interface RichFindTarget {
  editor: RichEditor;
  markUserIntent?: () => void;
}

// 普通段落复用 Range，CodeMirror 滚动后按原序号重新获取虚拟行。
export function richMatchRanges(view: EditorView, matches: RichMatch[]) {
  const doc = view.state.doc;
  const codeIndices: number[] = [];
  const ranges = matches.map((match, index) => {
    if (match.codePos === undefined) return richMatchRange(view, match);
    codeIndices.push(index);
    return undefined;
  });
  if (!codeIndices.length) return ranges;
  return () => {
    if (view.isDestroyed || view.state.doc !== doc) return [];
    for (const i of codeIndices) ranges[i] = richMatchRange(view, matches[i]);
    return ranges;
  };
}

const replacementDocs = new WeakMap<EditorView, ProseMirrorNode[]>();

export function replaceRichMatches(
  runtime: RichFindTarget,
  matches: RichMatch[],
  replacement: string,
) {
  if (!matches.length) return;
  const view = runtime.editor.prosemirrorView;
  const tr = closeHistory(view.state.tr);
  // 从后往前应用同一个事务，使所有命中的坐标和屏幕上的文档版本一致。
  for (let index = matches.length - 1; index >= 0; index--) {
    const { from, to } = matches[index];
    tr.insertText(replacement, from, to);
  }
  if (!tr.docChanged || tr.doc.eq(view.state.doc)) return;
  runtime.markUserIntent?.();
  view.dispatch(tr);
  view.dispatch(closeHistory(view.state.tr));
  const history = replacementDocs.get(view) ?? [];
  history.push(view.state.doc);
  if (history.length > 50) history.shift();
  replacementDocs.set(view, history);
}

export function undoRichReplacement(runtime: RichFindTarget) {
  const view = runtime.editor.prosemirrorView;
  const history = replacementDocs.get(view);
  // 只撤销仍处于栈顶的替换，不把替换后的手动输入一并撤掉。
  if (!history?.at(-1)?.eq(view.state.doc)) return;
  if (
    undo(view.state, (transaction) => {
      runtime.markUserIntent?.();
      view.dispatch(transaction);
    })
  )
    history.pop();
}
