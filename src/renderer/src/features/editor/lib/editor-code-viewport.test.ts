import { BlockNoteEditor } from "@blocknote/core";
import { codeFolding, foldEffect, foldedRanges } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createEditorCodeLineTarget,
  markPreviewCodeLines,
  readEditorCodeViewportAnchor,
  revealEditorCodeMatch,
} from "./editor-code-viewport";
import { editorSchema } from "./blocknote-schema";

beforeEach(() => {
  Object.defineProperties(Range.prototype, {
    getBoundingClientRect: {
      configurable: true,
      value: vi.fn(() => new DOMRect()),
    },
    getClientRects: {
      configurable: true,
      value: vi.fn(() => []),
    },
  });
});

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "elementFromPoint");
  Reflect.deleteProperty(document, "caretPositionFromPoint");
  vi.restoreAllMocks();
});

describe("editor code viewport", () => {
  it("captures and restores a semantic CodeMirror line", () => {
    const block = document.createElement("div");
    const parent = document.createElement("div");
    block.append(parent);
    document.body.append(block);
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: "first\nsecond\nthird" }),
    });
    const secondLineStart = view.state.doc.line(2).from;
    vi.spyOn(view, "posAtCoords").mockReturnValue(secondLineStart);
    vi.spyOn(view, "coordsAtPos").mockReturnValue({
      bottom: 104,
      left: 40,
      right: 40,
      top: 80,
    });
    const container = {
      getBoundingClientRect: () => ({ top: 100 }),
    };

    expect(
      readEditorCodeViewportAnchor(block, container, { x: 120, y: 124 }),
    ).toEqual({ topCodeLine: 2, topCodeLineOffset: 20 });
    expect(
      createEditorCodeLineTarget(block, 2)?.getBoundingClientRect().top,
    ).toBe(80);

    view.destroy();
  });

  it("reveals a search hit inside nested folds without touching focus or selection", () => {
    const block = document.createElement("div");
    const input = document.createElement("input");
    document.body.append(block, input);
    const doc =
      "class A {\n  m() {\n    hit()\n  }\n}\nfunction b(){\n  next()\n}";
    const view = new EditorView({
      parent: block,
      doc,
      extensions: [codeFolding()],
    });
    const line = (n: number) => view.state.doc.line(n);
    const fold = (start: number, end: number) =>
      foldEffect.of({ from: line(start).to, to: line(end).to });
    view.dispatch({ effects: [fold(1, 5), fold(2, 4), fold(6, 8)] });
    input.focus();
    const selection = view.state.selection;
    const from = doc.indexOf("hit");
    expect(revealEditorCodeMatch(block, from, from + 3)).toBe(true);
    expect(foldedRanges(view.state).size).toBe(1);
    expect(foldedRanges(view.state).iter().from).toBe(line(6).to);
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(revealEditorCodeMatch(block, 0, doc.length + 1)).toBe(false);
    view.destroy();
  });

  it("maps lines in a cloned CodeMirror preview across a fold", () => {
    const block = document.createElement("div");
    document.body.append(block);
    const view = new EditorView({
      parent: block,
      doc: "if (ok) {\n  yes()\n}\nnext()\nafter()\nlast()",
      extensions: [codeFolding()],
    });
    view.dispatch({
      effects: foldEffect.of({
        from: view.state.doc.line(1).to,
        to: view.state.doc.line(3).to,
      }),
    });
    const clone = block.cloneNode(true) as HTMLElement;
    markPreviewCodeLines(block, clone);
    const lines = clone.querySelectorAll<HTMLElement>(".cm-line");
    expect(lines[1].textContent).toBe("next()");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => lines[1],
    });
    expect(
      readEditorCodeViewportAnchor(
        clone,
        { getBoundingClientRect: () => ({ top: 0 }) },
        { x: 10, y: 10 },
      ).topCodeLine,
    ).toBe(4);
    expect(createEditorCodeLineTarget(clone, 4)).toBe(lines[1]);
    expect(createEditorCodeLineTarget(clone, 2)).toBe(lines[0]);
    expect(createEditorCodeLineTarget(clone, 6)).toBe(lines[3]);
    expect(block.querySelector("[data-editor-code-line]")).toBeNull();
    view.destroy();
  });

  it("finds semantic lines in the serialized code preview", () => {
    const editor = BlockNoteEditor.create({
      schema: editorSchema,
      initialContent: [
        {
          id: "code-block",
          type: "codeBlock",
          props: { language: "json" },
          content: "first\nsecond\nthird",
        },
      ],
    });
    const template = document.createElement("template");
    template.innerHTML = editor.blocksToFullHTML(editor.document);
    const block = template.content.firstElementChild as HTMLElement;
    document.body.append(block);
    const code = block.querySelector("pre code")!;
    expect(code.textContent).toBe("first\nsecond\nthird");
    vi.mocked(Range.prototype.getBoundingClientRect).mockImplementation(
      function (this: Range) {
        return new DOMRect(40, this.startOffset === 6 ? 80 : 56, 140, 24);
      },
    );
    Object.defineProperty(document, "caretPositionFromPoint", {
      configurable: true,
      value: vi.fn(() => ({ offsetNode: code.firstChild, offset: 8 })),
    });

    expect(
      createEditorCodeLineTarget(block, 2)?.getBoundingClientRect().top,
    ).toBe(80);
    expect(
      readEditorCodeViewportAnchor(
        block,
        { getBoundingClientRect: () => ({ top: 100 }) },
        { x: 120, y: 124 },
      ),
    ).toEqual({ topCodeLine: 2, topCodeLineOffset: 20 });
  });
});
