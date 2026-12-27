import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

// 依赖把合法的 0 当成没有起始值。每个 blockGroup 单独计数，内层列表不影响父级序号。
function buildNumbering(doc: Node) {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "blockGroup") {
      let next: number | null = null;
      node.forEach((container, offset) => {
        const item = container.firstChild;
        if (item?.type.name !== "numberedListItem") {
          next = null;
          return;
        }
        const index: number = next ?? item.attrs.start ?? 1;
        const from = pos + offset + 2;
        decorations.push(
          Decoration.node(from, from + item.nodeSize, {
            "data-index": String(index),
          }),
        );
        next = index + 1;
      });
    }
    // 块正文中的表格、图片、代码与行内文本都不会产生新的列表组。
    return (
      node.type.name === "blockGroup" || node.type.name === "blockContainer"
    );
  });
  return DecorationSet.create(doc, decorations);
}

export function createNumberedListIndexPlugin() {
  return new Plugin<DecorationSet>({
    key: new PluginKey("editor-numbered-list-index"),
    state: {
      init: (_config, state) => buildNumbering(state.doc),
      apply(tr, current) {
        if (!tr.docChanged) return current;
        // 普通键入只映射已有位置；移动、缩进、拆分或改变起始值时才重新计算。
        const inlineOnly = tr.steps.every((step, index) => {
          if (
            !(step instanceof ReplaceStep) ||
            step.slice.openStart ||
            step.slice.openEnd
          )
            return false;
          const before = tr.docs[index];
          const start = before.resolve(step.from);
          return (
            start.parent.inlineContent &&
            start.sameParent(before.resolve(step.to))
          );
        });
        return inlineOnly
          ? current.map(tr.mapping, tr.doc)
          : buildNumbering(tr.doc);
      },
    },
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}
