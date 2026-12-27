import { EditorView } from "@codemirror/view";
import { Schema } from "@tiptap/pm/model";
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
