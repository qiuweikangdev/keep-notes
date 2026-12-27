import { EditorView } from "@codemirror/view";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView as ProseMirrorView } from "@tiptap/pm/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createEditorCodeBlockNodeView } from "./editor-code-block-node-view";
import { revealEditorCodeMatch } from "./editor-code-viewport";

const schema = new Schema({
  nodes: {
    doc: { content: "codeBlock+" },
    codeBlock: {
      content: "text*",
      code: true,
      attrs: { language: { default: "text" } },
    },
    text: {},
  },
});

function codeNode(text: string) {
  return schema.nodes.codeBlock.create({}, text ? schema.text(text) : null);
}

const callbacks = new Map<Element, IntersectionObserverCallback>();
const destroyViews: Array<() => void> = [];

function show(element: Element, visible: boolean) {
  const callback = callbacks.get(element);
  if (!callback) throw new Error("No code observer");
  callback(
    [{ target: element, isIntersecting: visible } as IntersectionObserverEntry],
    {} as IntersectionObserver,
  );
}

function createView(text: string) {
  const output = createEditorCodeBlockNodeView.call(
    { renderType: "nodeView", props: { node: codeNode(text) } },
    { id: "code", props: { language: "text" }, content: text },
    { isEditable: true, updateBlock: vi.fn() } as never,
  );
  if (!("destroy" in output)) throw new Error("Expected a code node view");
  document.body.append(output.dom);
  destroyViews.push(output.destroy);
  return output;
}

describe("deferred code editor", () => {
  beforeEach(() => {
    Object.defineProperties(Range.prototype, {
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
      getClientRects: { configurable: true, value: () => [] },
    });
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          callbacks.set(target, this.callback);
        }
        unobserve(target: Element) {
          callbacks.delete(target);
        }
        disconnect() {
          for (const [target, fn] of callbacks)
            if (fn === this.callback) callbacks.delete(target);
        }
      },
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    for (const destroy of destroyViews.splice(0)) destroy();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    callbacks.clear();
  });

  it("observes blocks together, defers editors, and applies offscreen updates as text", () => {
    const first = createView("<span>x</span>\n");
    const second = createView("two");
    expect(callbacks.get(first.dom)).toBe(callbacks.get(second.dom));
    expect(first.dom.querySelector("pre code")?.textContent).toBe(
      "<span>x</span>\n",
    );
    expect(first.dom.querySelector("pre span")).toBeNull();
    expect(document.querySelector(".cm-editor")).toBeNull();
    first.update(codeNode("替换\n下一行"));
    show(first.dom, true);
    expect(first.dom.querySelector("pre")).toBeNull();
    expect(first.dom.querySelector(".cm-content")?.textContent).toBe(
      "替换下一行",
    );
    expect(second.dom.querySelector(".cm-editor")).toBeNull();
    const mounted = first.dom.querySelector(".cm-editor");
    show(first.dom, false);
    show(first.dom, true);
    vi.advanceTimersByTime(600);
    expect(first.dom.querySelector(".cm-editor")).toBe(mounted);
    show(first.dom, false);
    vi.advanceTimersByTime(600);
    expect(first.dom.querySelector(".cm-editor")).toBeNull();
    expect(first.dom.querySelector("code")?.textContent).toBe("替换\n下一行");
    destroyViews.pop()?.();
    expect(callbacks.has(second.dom)).toBe(false);
  });

  it("keeps code changes delivered after window blur without moving another selection", () => {
    const first = codeNode("abc");
    const doc = schema.nodes.doc.create(null, [first, codeNode("xyz")]);
    const parent = new ProseMirrorView(document.body, {
      state: EditorState.create({ doc, schema }),
      nodeViews: {
        codeBlock(node, view, getPos) {
          return createEditorCodeBlockNodeView.call(
            {
              renderType: "nodeView",
              props: { node, editor: { view }, getPos },
            },
            {
              id: "code",
              props: { language: "text" },
              content: node.textContent,
            },
            { isEditable: true, updateBlock: vi.fn() } as never,
          );
        },
      },
    });
    destroyViews.push(() => parent.destroy());
    const shell = parent.dom.querySelector<HTMLElement>(
      ".editor-code-block-shell",
    )!;
    show(shell, true);
    const cm = EditorView.findFromDOM(
      shell.querySelector<HTMLElement>(".cm-editor")!,
    )!;
    cm.focus();
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      expect(cm.hasFocus).toBe(false);
      expect(document.activeElement).toBe(cm.contentDOM);
      cm.dispatch({
        changes: { from: 1, insert: "中文🌱" },
        selection: { anchor: 5 },
        userEvent: "input.type.compose",
      });
      expect(parent.state.doc.firstChild?.textContent).toBe("a中文🌱bc");
      expect(parent.state.selection.head).toBe(6);
      // 组词最后一次提交可晚于正文选区切换，只映射新选区，不把光标拉回代码块。
      cm.contentDOM.blur();
      parent.dispatch(
        parent.state.tr.setSelection(
          TextSelection.create(
            parent.state.doc,
            parent.state.doc.firstChild!.nodeSize + 2,
          ),
        ),
      );
      cm.dispatch({
        changes: { from: 5, insert: "!" },
        userEvent: "input.type.compose",
      });
      expect(parent.state.doc.firstChild?.textContent).toBe("a中文🌱!bc");
      expect(parent.state.selection.$head.parent.textContent).toBe("xyz");
      expect(parent.state.selection.$head.parentOffset).toBe(1);
      parent.dispatch(parent.state.tr.insertText("x", 1));
      expect(cm.state.doc.toString()).toBe("xa中文🌱!bc");
      expect(parent.state.doc.firstChild?.textContent).toBe("xa中文🌱!bc");
    } finally {
      focus.mockRestore();
    }
  });

  it("activates the selected block before observer delivery and preserves search focus", () => {
    const view = createView("needle\ntext");
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    expect(revealEditorCodeMatch(view.dom, 0, 6)).toBe(true);
    expect(input).toHaveFocus();
    view.setSelection(1, 4);
    const element = view.dom.querySelector<HTMLElement>(".cm-editor")!;
    const cm = EditorView.findFromDOM(element)!;
    expect(cm.hasFocus).toBe(true);
    expect(
      cm.state.sliceDoc(
        cm.state.selection.main.from,
        cm.state.selection.main.to,
      ),
    ).toBe("eed");
    show(view.dom, false);
    vi.advanceTimersByTime(600);
    expect(view.dom.querySelector(".cm-editor")).toBe(element);
  });
});
