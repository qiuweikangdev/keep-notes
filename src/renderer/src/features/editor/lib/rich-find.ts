import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { closeHistory, undo } from "@tiptap/pm/history";
import type { RichBlockNoteRuntime } from "../components/blocknote-editor";
import { findTextMatches, type FindTextOptions } from "./find-in-file";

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
  if (!query) return matches;
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return;
    const codePos = block.type.name === "codeBlock" ? pos : undefined;
    let text = "";
    let start = 0;
    const flush = () => {
      if (!text) return;
      for (const match of findTextMatches(text, query, options)) {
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

export function richMatchRange(view: EditorView, match: RichMatch) {
  if (view.isDestroyed || match.to > view.state.doc.content.size) return;
  const start = view.domAtPos(match.from, 1);
  const end = view.domAtPos(match.to, -1);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range.collapsed ? undefined : range;
}

const replacementDocs = new WeakMap<EditorView, ProseMirrorNode[]>();

export function replaceRichMatches(
  runtime: RichBlockNoteRuntime,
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
  runtime.markUserIntent();
  view.dispatch(tr);
  view.dispatch(closeHistory(view.state.tr));
  const history = replacementDocs.get(view) ?? [];
  history.push(view.state.doc);
  if (history.length > 50) history.shift();
  replacementDocs.set(view, history);
}

export function undoRichReplacement(runtime: RichBlockNoteRuntime) {
  const view = runtime.editor.prosemirrorView;
  const history = replacementDocs.get(view);
  // 只撤销仍处于栈顶的替换，不把替换后的手动输入一并撤掉。
  if (!history?.at(-1)?.eq(view.state.doc)) return;
  if (
    undo(view.state, (transaction) => {
      runtime.markUserIntent();
      view.dispatch(transaction);
    })
  )
    history.pop();
}
