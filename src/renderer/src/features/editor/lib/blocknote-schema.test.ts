import { BlockNoteEditor as CoreEditorFactory } from "@blocknote/core";
import type { RichEditor as BlockNoteEditor } from "./editor-types";
import {
  FormattingToolbarExtension,
  SideMenuExtension,
} from "@blocknote/core/extensions";
import { BlockNoteView as BaseBlockNoteView } from "@blocknote/mantine";
import {
  foldable,
  foldEffect,
  foldedRanges,
  syntaxTree,
} from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import { EditorView, getDrawSelectionConfig } from "@codemirror/view";
import { AllSelection, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { closeHistory, undoDepth } from "@tiptap/pm/history";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import MarkdownIt from "markdown-it";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearInlineCodeEditingState,
  editorBlockSpecs,
  editorCodeBlockSupportedLanguages,
  editorSchema,
  normalizeInlineCodeMarkers,
} from "./blocknote-schema";
import {
  createEditorCodeBlockNodeView,
  shouldStopEditorCodeBlockNodeViewEvent,
} from "./editor-code-block-node-view";
import * as blocknoteSchemaModule from "./blocknote-schema";
import {
  parseMarkdown,
  preserveMarkdownSource,
  repairMarkdownSourceBeforeParse,
  serializeMarkdown,
} from "./markdown";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  setupCodeMirrorDomMeasurements();
});

function setupCodeMirrorDomMeasurements() {
  const createRect = () =>
    ({
      bottom: 0,
      height: 0,
      left: 0,
      right: 0,
      top: 0,
      width: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  const createRectList = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* iterator() {
        yield* [];
      },
    }) as DOMRectList;

  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: createRect,
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: createRectList,
  });
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [],
  });
}

function setupMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      addEventListener: () => undefined,
      addListener: () => undefined,
      dispatchEvent: () => false,
      matches: false,
      media: "",
      onchange: null,
      removeEventListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
}

function createMarkdownTableTestBlock() {
  return {
    type: "table" as const,
    content: {
      type: "tableContent" as const,
      headerRows: 1,
      rows: [
        { cells: ["2", "32", "434324234234234", "4324"] },
        { cells: ["111", "232323", "23423", "42344234"] },
        { cells: ["aa", "234234234234", "423424324", "22"] },
      ],
    },
  };
}

function renderInlineCodeTestEditor(trailingText = "") {
  setupMatchMedia();
  const editor = CoreEditorFactory.create({
    schema: editorSchema,
    initialContent: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "test",
            styles: {
              code: true,
            },
          },
          ...(trailingText
            ? [
                {
                  type: "text" as const,
                  text: trailingText,
                  styles: {},
                },
              ]
            : []),
        ],
      },
    ],
  });
  const { container } = render(createElement(BlockNoteView, { editor }));
  let inlineCodePosition: number | undefined;
  editor.prosemirrorState.doc.descendants((node, position) => {
    if (!node.isText || node.text !== "test") return true;
    inlineCodePosition = position;
    return false;
  });
  if (inlineCodePosition === undefined) {
    throw new Error("Expected inline code position");
  }

  return {
    container,
    editor,
    inlineCodePosition,
    view: editor.prosemirrorView,
  };
}

function mockCursorCoordinatesAfterDetachedMeasure() {
  let measurementCount = 0;

  return vi
    .spyOn(EditorView.prototype, "coordsAtPos")
    .mockImplementation(() => {
      measurementCount += 1;
      if (measurementCount === 1) return null;

      return { bottom: 24, left: 100, right: 100, top: 4 };
    });
}

function mockCursorCoordinatesUntilLayoutIsReady() {
  let isLayoutReady = false;
  vi.spyOn(EditorView.prototype, "coordsAtPos").mockImplementation(() =>
    isLayoutReady ? { bottom: 24, left: 100, right: 100, top: 4 } : null,
  );

  return () => {
    isLayoutReady = true;
  };
}

function setupClipboardEvent() {
  Object.defineProperty(window, "ClipboardEvent", {
    configurable: true,
    value: Event,
  });
  Object.defineProperty(globalThis, "ClipboardEvent", {
    configurable: true,
    value: Event,
  });
}

function simulateTextInput(editor: BlockNoteEditor, text: string) {
  const view = editor.prosemirrorView;
  const { from, to } = view.state.selection;
  const fallback = () => view.state.tr.insertText(text, from, to);
  const handled = view.someProp("handleTextInput", (handler) =>
    handler(view, from, to, text, fallback),
  );

  if (!handled) {
    view.dispatch(fallback());
  }
}

function typeString(editor: BlockNoteEditor, value: string) {
  for (const character of value) {
    simulateTextInput(editor, character);
  }
}

function getInlineText(block: { content: unknown }) {
  return (block.content as Array<{ type: string; text: string }>)
    .map((content) => content.text)
    .join("");
}

function getDocumentSummary(editor: BlockNoteEditor) {
  return editor.document.map((block) => ({
    text: getInlineText(block),
    type: block.type,
  }));
}

function pressKey(editor: BlockNoteEditor, key: string) {
  const view = editor.prosemirrorView;
  const event = new KeyboardEvent("keydown", { key });
  view.someProp("handleKeyDown", (handler) => handler(view, event));
}

function getCodeMirrorView(container: HTMLElement) {
  const editorElement = container.querySelector<HTMLElement>(
    ".editor-code-block__codemirror .cm-editor",
  );
  expect(editorElement).not.toBe(null);

  const view = EditorView.findFromDOM(editorElement as HTMLElement);
  expect(view).not.toBe(null);

  return view as EditorView;
}

function mountCodeBlock(content: string, language = "ts") {
  setupMatchMedia();
  const editor = CoreEditorFactory.create({
    schema: editorSchema,
    initialContent: [{ type: "codeBlock", props: { language }, content }],
  });
  const { container } = render(createElement(BlockNoteView, { editor }));
  const view = getCodeMirrorView(container);
  const fold = (lineNumber: number) => {
    const line = view.state.doc.line(lineNumber);
    const range = foldable(view.state, line.from, line.to);
    expect(range).not.toBeNull();
    view.dispatch({ effects: foldEffect.of(range!) });
    return range!;
  };
  return { container, view, fold };
}

function readCodeBlockNodeViewStopDecision(target: Element, eventType: string) {
  let decision: boolean | undefined;
  target.addEventListener(
    eventType,
    (event) => {
      decision = shouldStopEditorCodeBlockNodeViewEvent(event);
    },
    { once: true },
  );
  target.dispatchEvent(
    new MouseEvent(eventType, {
      bubbles: true,
      cancelable: true,
    }),
  );

  return decision;
}

describe("editor BlockNote schema", () => {
  it("preserves ordered list starts and continuation paragraphs around nested lists", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const source = "10. parent\n    - child\n\n    paragraph\n\n11. next\n";
    const blocks = await parseMarkdown(editor, source);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      type: "numberedListItem",
      props: { start: 10 },
      children: [{ type: "bulletListItem" }, { type: "paragraph" }],
    });
    editor.replaceBlocks(editor.document, blocks);
    const baseline = await serializeMarkdown(editor, editor.document);
    editor.updateBlock(editor.document[0], { content: "parent edited" });
    const edited = await serializeMarkdown(editor, editor.document);
    const saved = preserveMarkdownSource(source, baseline, edited);
    for (const markdown of [edited, saved]) {
      const reopened = await parseMarkdown(editor, markdown);
      expect(reopened).toHaveLength(2);
      expect(reopened[0]).toMatchObject({
        props: { start: 10 },
        children: [{ type: "bulletListItem" }, { type: "paragraph" }],
      });
      const html = document.createElement("div");
      html.innerHTML = new MarkdownIt().render(markdown);
      expect(html.querySelector("ol")?.getAttribute("start")).toBe("10");
      expect(html.querySelectorAll("ol > li")).toHaveLength(2);
      expect(html.querySelector("ol > li > p:last-child")?.textContent).toBe(
        "paragraph",
      );
    }
  });
  it("does not escape template literals inside fenced code", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const source = "```js\nconst text = `hello`;\n```\n";
    const blocks = await parseMarkdown(editor, source);
    expect(await serializeMarkdown(editor, blocks)).toBe(source);
  });
  it("keeps escaped backticks literal after load, normalization, editing and export", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const source = "literal \\`token\\` and `real code`\n";
    editor.replaceBlocks(editor.document, await parseMarkdown(editor, source));
    normalizeInlineCodeMarkers(editor);
    const blocks = editor.document;
    const baseline = await serializeMarkdown(editor, blocks);
    expect(baseline).toContain("\\`token\\`");
    const text = blocks[0].content;
    expect(text).toContainEqual(
      expect.objectContaining({
        text: "literal `token` and ",
        styles: { literalBacktick: true },
      }),
    );
    editor.insertBlocks(
      [{ type: "paragraph", content: "Another paragraph" }],
      blocks[0],
      "after",
    );
    const saved = preserveMarkdownSource(
      source,
      baseline,
      await serializeMarkdown(editor, editor.document),
    );
    const html = new MarkdownIt().render(saved);
    expect(html).toContain("literal `token` and <code>real code</code>");
    const reopened = await parseMarkdown(editor, saved);
    editor.replaceBlocks(editor.document, reopened);
    normalizeInlineCodeMarkers(editor);
    expect(await serializeMarkdown(editor, editor.document)).toContain(
      "\\`token\\`",
    );
  });
  it("replaces the default code block while preserving common blocks", () => {
    expect(Object.keys(editorBlockSpecs)).toContain("paragraph");
    expect(Object.keys(editorBlockSpecs)).toContain("quote");
    expect(Object.keys(editorBlockSpecs)).toContain("checkListItem");
    expect(Object.keys(editorBlockSpecs)).toContain("bulletListItem");
    expect(editorBlockSpecs.codeBlock.config.type).toBe("codeBlock");
  });

  it("removes Mod shortcuts from slash menu block commands", () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const shortcutExtensionKeys = [
      "heading-shortcuts",
      "paragraph-shortcuts",
      "quote-block-shortcuts",
      "toggle-list-item-shortcuts",
      "numbered-list-item-shortcuts",
      "bullet-list-item-shortcuts",
      "check-list-item-shortcuts",
    ];

    for (const key of shortcutExtensionKeys) {
      const extension = editor.getExtension(key) as
        | { keyboardShortcuts?: Record<string, unknown> }
        | undefined;
      expect(
        Object.keys(extension?.keyboardShortcuts ?? {}).filter((shortcut) =>
          shortcut.startsWith("Mod-"),
        ),
      ).toEqual([]);
    }
  });

  it("configures code block supported language metadata", () => {
    expect(editorCodeBlockSupportedLanguages.javascript).toEqual({
      name: "JavaScript",
      aliases: ["js", "mjs", "cjs"],
    });
    expect(editorCodeBlockSupportedLanguages.typescript.aliases).toContain(
      "ts",
    );
    expect(editorCodeBlockSupportedLanguages.cpp.aliases).toContain("c++");
  });

  it("preserves code block extensions for input rules", () => {
    expect(editorBlockSpecs.codeBlock.extensions?.length).toBeGreaterThan(0);
    expect(editorBlockSpecs.codeBlock.implementation.toExternalHTML).toBeTypeOf(
      "function",
    );
  });

  it("round-trips code block language and multiline content through internal clipboard HTML", () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const code = '// 声明\nvar age int = 18\n\n  fmt.Println("<div>")';
    const html = editor.blocksToFullHTML([
      {
        type: "codeBlock",
        props: { language: "go" },
        content: code,
      },
    ]);

    expect(editor.tryParseHTMLToBlocks(html)).toMatchObject([
      {
        type: "codeBlock",
        props: { language: "go" },
        content: [{ type: "text", text: code, styles: {} }],
      },
    ]);
  });

  it("lets parent editor continue selection drags over CodeMirror node views", () => {
    const codeMirror = document.createElement("div");
    codeMirror.className = "editor-code-block__codemirror";
    const content = document.createElement("div");
    content.className = "cm-content";
    const gutter = document.createElement("div");
    gutter.className = "cm-gutters";
    codeMirror.append(content, gutter);

    expect(readCodeBlockNodeViewStopDecision(content, "mousemove")).toBe(false);
    expect(readCodeBlockNodeViewStopDecision(content, "mouseup")).toBe(false);
    expect(readCodeBlockNodeViewStopDecision(content, "mousedown")).toBe(true);
    expect(readCodeBlockNodeViewStopDecision(gutter, "mousemove")).toBe(true);
  });

  it("isolates code block DOM events from the outer ProseMirror editor like Milkdown", () => {
    const output = createEditorCodeBlockNodeView.call(
      {
        props: undefined,
        renderType: "nodeView",
      },
      {
        id: "block-1",
        type: "codeBlock",
        props: { language: "ts" },
        content: "const a = 1",
        children: [],
      } as never,
      {
        isEditable: true,
        updateBlock: vi.fn(),
      } as never,
    ) as {
      destroy?: () => void;
      stopEvent?: (event: Event) => boolean;
    };

    expect(output.stopEvent?.(new KeyboardEvent("keydown"))).toBe(true);
    output.destroy?.();
  });

  it("renders code blocks as self-contained Milkdown-style CodeMirror node views", () => {
    const output = createEditorCodeBlockNodeView.call(
      {
        props: undefined,
        renderType: "nodeView",
      },
      {
        id: "block-1",
        type: "codeBlock",
        props: { language: "json" },
        content: '{\n  "ok": true\n}',
        children: [],
      } as never,
      {
        isEditable: true,
        updateBlock: vi.fn(),
      } as never,
    ) as {
      contentDOM?: HTMLElement;
      destroy?: () => void;
      dom: HTMLElement;
      stopEvent?: (event: Event) => boolean;
    };

    expect(output.contentDOM).toBeUndefined();
    expect(output.stopEvent?.(new KeyboardEvent("keydown"))).toBe(true);
    expect(
      output.dom.querySelector(".editor-code-block__codemirror .cm-editor"),
    ).not.toBe(null);

    output.destroy?.();
  });

  it("keeps the focused code block cursor continuously visible and emphasized", () => {
    const output = createEditorCodeBlockNodeView.call(
      {
        props: undefined,
        renderType: "nodeView",
      },
      {
        id: "block-1",
        type: "codeBlock",
        props: { language: "text" },
        content: "",
        children: [],
      } as never,
      {
        isEditable: true,
        updateBlock: vi.fn(),
      } as never,
    ) as {
      destroy?: () => void;
      dom: HTMLElement;
    };
    const editorElement = output.dom.querySelector<HTMLElement>(
      ".editor-code-block__codemirror .cm-editor",
    );
    const view = EditorView.findFromDOM(editorElement as HTMLElement);

    expect(view).not.toBe(null);
    expect(
      getDrawSelectionConfig((view as EditorView).state).cursorBlinkRate,
    ).toBe(0);
    const cursorRules = Array.from(document.styleSheets)
      .flatMap((styleSheet) => Array.from(styleSheet.cssRules))
      .filter(
        (rule) =>
          rule instanceof CSSStyleRule &&
          rule.selectorText.includes(".cm-cursor"),
      );
    const cursorRule = cursorRules.find(
      (rule) =>
        (rule as CSSStyleRule).selectorText.endsWith(
          ".cm-focused .cm-cursor",
        ) &&
        (rule as CSSStyleRule).style.getPropertyValue("border-left-color") ===
          "var(--editor-code-block-cursor)",
    );

    expect(cursorRule).not.toBeUndefined();
    expect(
      (cursorRule as CSSStyleRule).style.getPropertyValue("border-left-style"),
    ).toBe("solid");
    expect(
      (cursorRule as CSSStyleRule).style.getPropertyValue("border-left-width"),
    ).toBe("var(--editor-code-block-cursor-width, 2px)");

    output.destroy?.();
  });

  it.each([
    ["bash", "syntax"],
    ["text", "plain"],
    ["env", "plain"],
    ["dotenv", "plain"],
    ["yaml", "syntax"],
    ["sql", "syntax"],
    ["go", "syntax"],
  ])(
    "exposes the normalized %s language on the code block shell",
    async (language, highlightMode) => {
      setupMatchMedia();
      const editor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [
          {
            type: "codeBlock",
            props: { language },
            content: "plain content",
          },
        ],
      });
      const { container } = render(createElement(BlockNoteView, { editor }));

      await waitFor(() => {
        const shell = container.querySelector<HTMLElement>(
          ".editor-code-block-shell",
        );
        expect(shell?.dataset.language).toBe(language);
        expect(shell?.dataset.highlightMode).toBe(highlightMode);
      });
    },
  );

  it.each([
    ["sql", "SELECT id FROM users WHERE active = true;", "Statement"],
    ["go", 'package main\nfunc main() { println("ok") }', "FunctionDecl"],
  ])(
    "loads %s syntax highlighting in the mounted code editor",
    async (language, content, expectedNode) => {
      setupMatchMedia();
      const editor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [{ type: "codeBlock", props: { language }, content }],
      });
      const { container } = render(createElement(BlockNoteView, { editor }));

      await waitFor(() => {
        const codeMirror = getCodeMirrorView(container);
        expect(syntaxTree(codeMirror.state).toString()).toContain(expectedNode);
        expect(codeMirror.contentDOM.querySelector("span")).not.toBeNull();
      });
    },
  );

  it("keeps the shell language synchronized after a code language change", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "js" },
          content: "echo ready",
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const getShell = () =>
      container.querySelector<HTMLElement>(".editor-code-block-shell");
    const getContentFontWeight = () =>
      getComputedStyle(getCodeMirrorView(container).contentDOM).fontWeight;
    const getScrollerFontFamily = () =>
      getComputedStyle(getCodeMirrorView(container).scrollDOM).fontFamily;

    await waitFor(() => {
      expect(getShell()?.dataset.language).toBe("javascript");
      expect(getShell()?.dataset.highlightMode).toBe("syntax");
      expect(getContentFontWeight()).toBe("600");
      expect(getScrollerFontFamily()).toContain('"SF Mono"');
    });

    editor.updateBlock(editor.document[0], { props: { language: "bash" } });
    await waitFor(() => {
      expect(getShell()?.dataset.language).toBe("bash");
      expect(getShell()?.dataset.highlightMode).toBe("syntax");
      expect(getContentFontWeight()).toBe("600");
      expect(getScrollerFontFamily()).toContain('"SF Mono"');
    });

    editor.updateBlock(editor.document[0], { props: { language: "env" } });
    await waitFor(() => {
      expect(getShell()?.dataset.language).toBe("env");
      expect(getShell()?.dataset.highlightMode).toBe("plain");
      expect(getContentFontWeight()).toBe("400");
      expect(getScrollerFontFamily()).toContain('"PingFang SC"');
    });

    editor.updateBlock(editor.document[0], { props: { language: "python" } });
    await waitFor(() => {
      expect(getShell()?.dataset.language).toBe("python");
      expect(getShell()?.dataset.highlightMode).toBe("syntax");
      expect(getContentFontWeight()).toBe("600");
      expect(getScrollerFontFamily()).toContain('"SF Mono"');
    });
  });

  it("undoes code input before undoing code block creation", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.insertBlocks(
      [{ type: "codeBlock", content: "" }],
      editor.document[0],
      "after",
    );

    await waitFor(() => {
      expect(editor.document.some((block) => block.type === "codeBlock")).toBe(
        true,
      );
    });
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    codeMirror.dispatch({
      changes: { from: 0, insert: "const value = 1;" },
      userEvent: "input.type",
    });

    const undoModifier = /Mac|iPhone|iPad/.test(navigator.platform)
      ? { metaKey: true }
      : { ctrlKey: true };
    const undoInCodeMirror = () =>
      codeMirror.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "z",
          ...undoModifier,
        }),
      );

    undoInCodeMirror();
    await waitFor(() => {
      expect(codeMirror.state.doc.toString()).toBe("");
      expect(editor.document.some((block) => block.type === "codeBlock")).toBe(
        true,
      );
    });

    undoInCodeMirror();
    await waitFor(() => {
      expect(editor.document.some((block) => block.type === "codeBlock")).toBe(
        false,
      );
    });
  });

  it("keeps unrelated code folds through document undo and redo", () => {
    const content = "function first() {\n  return 1;\n}\nnext()";
    const { view, fold } = mountCodeBlock(content);
    view.focus();
    view.dispatch({ selection: { anchor: content.length } });
    const first = fold(1);
    view.dispatch({
      changes: { from: content.length, insert: "x" },
      selection: { anchor: content.length + 1 },
      userEvent: "input.type",
    });
    expect(foldedRanges(view.state).size).toBe(1);
    for (const redo of [false, true]) {
      fireEvent.keyDown(view.contentDOM, {
        key: "z",
        shiftKey: redo,
        ...(/Mac|iPhone|iPad/.test(navigator.platform)
          ? { metaKey: true }
          : { ctrlKey: true }),
      });
      expect(view.state.doc.toString()).toBe(redo ? content + "x" : content);
      expect(foldedRanges(view.state).size).toBe(1);
      expect(foldedRanges(view.state).iter().from).toBe(first.from);
    }
  });

  it("undoes CodeMirror input one completed line at a time", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "codeBlock", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();

    const typeCode = (text: string) => {
      const from = codeMirror.state.selection.main.from;
      codeMirror.dispatch({
        changes: { from, insert: text },
        selection: { anchor: from + text.length },
        userEvent: "input.type",
      });
    };
    const pressEnterInCodeMirror = () =>
      codeMirror.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
        }),
      );

    typeCode("a");
    pressEnterInCodeMirror();
    typeCode("b");
    pressEnterInCodeMirror();
    typeCode("c");
    expect(codeMirror.state.doc.toString()).toBe("a\nb\nc");

    const undoModifier = /Mac|iPhone|iPad/.test(navigator.platform)
      ? { metaKey: true }
      : { ctrlKey: true };
    const undoInCodeMirror = () =>
      codeMirror.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "z",
          ...undoModifier,
        }),
      );

    undoInCodeMirror();
    expect(codeMirror.state.doc.toString()).toBe("a\nb");

    undoInCodeMirror();
    expect(codeMirror.state.doc.toString()).toBe("a");
  });

  it("undoes code input from the document history after leaving the code block", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "codeBlock", content: "original" },
        { type: "paragraph", content: "paragraph" },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    codeMirror.dispatch({
      changes: { from: 8, insert: " edited" },
      selection: { anchor: 15 },
      userEvent: "input.type",
    });
    editor.setTextCursorPosition(editor.document[1].id, "end");
    editor.focus();

    expect(editor.undo()).toBe(true);
    expect(codeMirror.state.doc.toString()).toBe("original");
    expect(editor.prosemirrorState.doc.textContent).toBe("originalparagraph");
    expect(editor.redo()).toBe(true);
    expect(codeMirror.state.doc.toString()).toBe("original edited");
  });

  it("undoes the latest document edit even when an older code block has focus", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "codeBlock", content: "original" },
        { type: "paragraph", content: "paragraph" },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    codeMirror.dispatch({
      changes: { from: 8, insert: " edited" },
      userEvent: "input.type",
    });
    editor.setTextCursorPosition(editor.document[1].id, "end");
    const view = editor.prosemirrorView;
    view.dispatch(closeHistory(view.state.tr.insertText(" latest")));
    codeMirror.focus();
    const modifier = /Mac|iPhone|iPad/.test(navigator.platform)
      ? { metaKey: true }
      : { ctrlKey: true };
    fireEvent.keyDown(codeMirror.contentDOM, { key: "z", ...modifier });

    expect(editor.prosemirrorState.doc.textContent).toBe(
      "original editedparagraph",
    );
    expect(codeMirror.state.doc.toString()).toBe("original edited");
  });

  it("keeps code input undoable after deleting and restoring the code block", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "codeBlock", content: "original" },
        { type: "paragraph", content: "paragraph" },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    codeMirror.dispatch({
      changes: { from: 8, insert: " edited" },
      userEvent: "input.type",
    });
    editor.transact((tr) => {
      closeHistory(tr);
      editor.removeBlocks([editor.document[0]]);
    });

    expect(editor.undo()).toBe(true);
    expect(getCodeMirrorView(container).state.doc.toString()).toBe(
      "original edited",
    );
    expect(editor.undo()).toBe(true);
    expect(getCodeMirrorView(container).state.doc.toString()).toBe("original");
  });

  it("routes native code block undo and redo to the document history", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "codeBlock", content: "original" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    codeMirror.dispatch({
      changes: { from: 8, insert: " edited" },
      userEvent: "input.type",
    });
    expect(undoDepth(editor.prosemirrorState)).toBe(1);

    codeMirror.contentDOM.dispatchEvent(
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "historyUndo",
      }),
    );
    expect(codeMirror.state.doc.toString()).toBe("original");
    codeMirror.contentDOM.dispatchEvent(
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "historyRedo",
      }),
    );
    expect(codeMirror.state.doc.toString()).toBe("original edited");
  });

  it.each(["z", "y"])("redoes code input with the %s shortcut", (key) => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "codeBlock", content: "original" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    codeMirror.dispatch({
      changes: { from: 8, insert: " edited" },
      userEvent: "input.type",
    });
    const modifier = /Mac|iPhone|iPad/.test(navigator.platform)
      ? { metaKey: true }
      : { ctrlKey: true };
    fireEvent.keyDown(codeMirror.contentDOM, { key: "z", ...modifier });
    expect(codeMirror.state.doc.toString()).toBe("original");
    fireEvent.keyDown(codeMirror.contentDOM, {
      key,
      shiftKey: key === "z",
      ...modifier,
    });
    expect(codeMirror.state.doc.toString()).toBe("original edited");
  });

  it("invalidates document redo when typing a new change in a code block", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "codeBlock", content: "original" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    codeMirror.dispatch({
      changes: { from: 8, insert: " old" },
      userEvent: "input.type",
    });
    expect(editor.undo()).toBe(true);
    codeMirror.focus();
    codeMirror.dispatch({
      changes: { from: 8, insert: " new" },
      userEvent: "input.type",
    });

    expect(editor.redo()).toBe(false);
    expect(codeMirror.state.doc.toString()).toBe("original new");
  });

  it("undoes edits in multiple code blocks in document order", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "codeBlock", content: "first" },
        { type: "codeBlock", content: "second" },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirrors = Array.from(
      container.querySelectorAll<HTMLElement>(".cm-editor"),
    ).map((element) => EditorView.findFromDOM(element)!);
    for (const codeMirror of codeMirrors) {
      codeMirror.focus();
      codeMirror.dispatch({
        changes: { from: codeMirror.state.doc.length, insert: " edited" },
        userEvent: "input.type",
      });
    }
    codeMirrors[0].focus();
    const modifier = /Mac|iPhone|iPad/.test(navigator.platform)
      ? { metaKey: true }
      : { ctrlKey: true };
    fireEvent.keyDown(codeMirrors[0].contentDOM, { key: "z", ...modifier });
    expect(codeMirrors.map((view) => view.state.doc.toString())).toEqual([
      "first edited",
      "second",
    ]);
    expect(editor.undo()).toBe(true);
    expect(codeMirrors.map((view) => view.state.doc.toString())).toEqual([
      "first",
      "second",
    ]);
  });

  it("keeps paste separate from adjacent code typing", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "codeBlock", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    for (const [insert, inputEvent] of [
      ["typed", "input.type"],
      [" pasted", "input.paste"],
      [" after", "input.type"],
    ]) {
      const from = codeMirror.state.doc.length;
      codeMirror.dispatch({
        changes: { from, insert },
        selection: { anchor: from + insert.length },
        userEvent: inputEvent,
      });
    }
    for (const expected of ["typed pasted", "typed", ""]) {
      expect(editor.undo()).toBe(true);
      expect(codeMirror.state.doc.toString()).toBe(expected);
    }
  });

  it("keeps one code input composition together across long candidate updates", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "codeBlock", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const codeMirror = getCodeMirrorView(container);
    codeMirror.focus();
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    for (const [insert, inputEvent] of [
      ["n", "input.type.compose.start"],
      ["ni", "input.type.compose"],
      ["你", "input.type.compose"],
    ]) {
      now += 1000;
      codeMirror.dispatch({
        changes: { from: 0, to: codeMirror.state.doc.length, insert },
        selection: { anchor: insert.length },
        userEvent: inputEvent,
      });
    }
    expect(undoDepth(editor.prosemirrorState)).toBe(1);
    expect(editor.undo()).toBe(true);
    expect(codeMirror.state.doc.toString()).toBe("");
  });

  it("does not expose a BlockNote Shiki highlighter for editor code blocks", () => {
    expect("createEditorCodeBlockHighlighter" in blocknoteSchemaModule).toBe(
      false,
    );
  });

  it("parses markdown bullet lines as sibling bullet list items", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const blocks = await editor.tryParseMarkdownToBlocks("* 1\n* 2\n* List");

    expect(
      blocks.map((block) => ({
        text: getInlineText(block),
        type: block.type,
      })),
    ).toEqual([
      { type: "bulletListItem", text: "1" },
      { type: "bulletListItem", text: "2" },
      { type: "bulletListItem", text: "List" },
    ]);
    expect(blocks.map(getInlineText).join("")).not.toContain("*");
  });

  it("serializes multiline nested list descendants with matching Markdown indentation", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const source = [
      "* parent",
      "  * child one line one",
      "    child one line two",
      "  * child two line one",
      "    child two line two",
      "* sibling",
    ].join("\n");

    const blocks = await parseMarkdown(editor, source);
    const serialized = await serializeMarkdown(editor, blocks);
    expect(serialized).toBe(`${source}\n`);
    expect(blocks[0]).toMatchObject({
      type: "bulletListItem",
      children: [
        {
          type: "bulletListItem",
          children: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "child one line two" }],
            },
          ],
        },
        {
          type: "bulletListItem",
          children: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "child two line two" }],
            },
          ],
        },
      ],
    });
  });

  it("serializes nested list siblings without spacer lines", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const source = [
      "# 测试",
      "",
      "* 列表1",
      "",
      "  * 列表2",
      "",
      "  * test222332232223222 `行32内代码`",
      "",
      "  * `2行内代码`",
    ].join("\n");

    const blocks = await parseMarkdown(editor, source);
    const serialized = await serializeMarkdown(editor, blocks);

    expect(serialized).toBe(
      "# 测试\n\n* 列表1\n  * 列表2\n  * test222332232223222 `行32内代码`\n  * `2行内代码`\n",
    );
  });

  it("preserves nested list indentation and source markers after a child edit", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const source = [
      "- parent",
      "  - child one",
      "    child continuation",
      "  - child two",
      "    child continuation two",
      "- sibling",
    ].join("\n");
    const blocks = await parseMarkdown(editor, source);
    const baseline = await serializeMarkdown(editor, blocks);
    const parent = blocks[0];
    const editedBlocks: import("./editor-types").RichPartialBlock[] =
      blocks.map((block, blockIndex) =>
        blockIndex !== 0
          ? block
          : {
              ...block,
              children: block.children.map((child, childIndex) =>
                childIndex !== 0
                  ? child
                  : {
                      ...child,
                      children: child.children.map((nested, nestedIndex) =>
                        nestedIndex !== 0 || nested.type !== "paragraph"
                          ? nested
                          : {
                              ...nested,
                              content: [
                                {
                                  type: "text" as const,
                                  text: "child continuation updated",
                                  styles: {},
                                },
                              ],
                            },
                      ),
                    },
              ),
            },
      );

    expect(parent.type).toBe("bulletListItem");
    const edited = await serializeMarkdown(editor, editedBlocks);
    expect(preserveMarkdownSource(source, baseline, edited)).toBe(
      source.replace("child continuation", "child continuation updated"),
    );
  });

  it("keeps an asterisk in bullet text instead of treating it as another marker", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const blocks = await parseMarkdown(editor, "* Use * as a wildcard");

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "bulletListItem",
      content: [{ type: "text", text: "Use * as a wildcard" }],
    });
  });

  it("parses a bare URL in a markdown bullet as a link", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const url =
      "https://x1n6w1z0bhz.feishu.cn/wiki/IqG8wokD2i2WuckNjhZcfR9pnHh";
    const blocks = await parseMarkdown(editor, `* ${url}`);

    expect(blocks[0]).toMatchObject({
      type: "bulletListItem",
      content: [
        {
          type: "link",
          href: url,
          content: [{ type: "text", text: url }],
        },
      ],
    });
  });

  it("keeps fence metadata separate from code content", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const source = '```bash title="任务轮询"\n不断从数据库查任务\n```';
    const blocks = await parseMarkdown(editor, source);
    expect(blocks[0]).toMatchObject({
      type: "codeBlock",
      props: { language: 'bash title="任务轮询"' },
    });
    expect(getInlineText(blocks[0])).toBe("不断从数据库查任务");
  });

  it("parses markdown inline code as styled text instead of source markers", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const blocks = await editor.tryParseMarkdownToBlocks("这是 `测试` 文本");

    expect(getInlineText(blocks[0])).toBe("这是 测试 文本");
    expect(blocks[0].content).toEqual([
      {
        type: "text",
        text: "这是 ",
        styles: {},
      },
      {
        type: "text",
        text: "测试",
        styles: {
          code: true,
        },
      },
      {
        type: "text",
        text: " 文本",
        styles: {},
      },
    ]);
  });

  it("continues typed bullet lists without leaving markdown markers in text", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    typeString(editor, "* ");
    typeString(editor, "1");
    pressKey(editor, "Enter");
    typeString(editor, "2");
    pressKey(editor, "Enter");
    typeString(editor, "List");

    expect(getDocumentSummary(editor)).toEqual([
      { type: "bulletListItem", text: "1" },
      { type: "bulletListItem", text: "2" },
      { type: "bulletListItem", text: "List" },
    ]);
    expect(editor.document.map(getInlineText).join("")).not.toContain("*");
  });

  it.each(["bulletListItem", "numberedListItem", "checkListItem"] as const)(
    "keeps a typed dash in an existing %s",
    (type) => {
      setupMatchMedia();
      const editor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [{ type, content: "" }],
      });
      render(createElement(BlockNoteView, { editor }));

      editor.setTextCursorPosition(editor.document[0].id, "start");
      typeString(editor, "- text");

      expect(getDocumentSummary(editor)).toEqual([{ type, text: "- text" }]);
    },
  );

  it("round-trips an Enter-created empty list item before code", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "bulletListItem", content: "第一项" },
        { type: "bulletListItem", content: "第二项" },
        {
          type: "codeBlock",
          content: "var p *int = &a",
          props: { language: "text" },
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    const source = "- 第一项\n- 第二项\n\n```text\nvar p *int = &a\n```\n";
    const baseline = await serializeMarkdown(editor, editor.document);
    editor.setTextCursorPosition(editor.document[1].id, "end");
    pressKey(editor, "Enter");
    const exported = await serializeMarkdown(editor, editor.document);
    const saved = preserveMarkdownSource(source, baseline, exported);
    const reopened = await parseMarkdown(editor, saved);
    expect(
      reopened.map((block) => ({
        type: block.type,
        text: getInlineText(block),
      })),
    ).toEqual([
      { type: "bulletListItem", text: "第一项" },
      { type: "bulletListItem", text: "第二项" },
      { type: "bulletListItem", text: "" },
      { type: "codeBlock", text: "var p *int = &a" },
    ]);
    typeString(editor, "第三项");
    const filled = await serializeMarkdown(editor, editor.document);
    const filledSource = preserveMarkdownSource(saved, exported, filled);
    expect(
      (await parseMarkdown(editor, filledSource)).map(getInlineText),
    ).toEqual(["第一项", "第二项", "第三项", "var p *int = &a"]);
  });

  it("persists an empty bullet at the end of a list", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "bulletListItem", content: "列表1" },
        { type: "bulletListItem", content: "列表2" },
        {
          type: "bulletListItem",
          content: "列表3",
          children: [{ type: "bulletListItem", content: "列表3-3" }],
        },
        { type: "bulletListItem", content: "列表4" },
        { type: "bulletListItem", content: "" },
      ],
    });

    await expect(serializeMarkdown(editor, editor.document)).resolves.toBe(
      ["* 列表1", "* 列表2", "* 列表3", "  * 列表3-3", "* 列表4", "*", ""].join(
        "\n",
      ),
    );
    expect(editor.document).toHaveLength(5);
    expect(editor.document.at(-1)).toMatchObject({
      type: "bulletListItem",
      content: [],
    });
  });

  it("keeps Markdown image paths when round-tripping through BlockNote", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const source = "![demo](images/demo.png)\n";

    const blocks = await parseMarkdown(editor, source);
    const serialized = await serializeMarkdown(editor, blocks);

    expect(blocks[0]).toMatchObject({
      type: "image",
      props: { name: "demo", url: "images/demo.png" },
    });
    expect(serialized).toBe(source);
    expect(serialized).not.toContain("data:image/");
  });

  it("keeps real BlockNote markdown structure across serialization batches", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        ...Array.from({ length: 23 }, (_, index) => ({
          type: "paragraph" as const,
          content: `Paragraph ${index + 1}`,
        })),
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "bulletListItem" as const,
          content: `Bullet item ${index + 1}`,
        })),
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "checkListItem" as const,
          props: { checked: index % 2 === 0 },
          content: `Check item ${index + 1}`,
        })),
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "toggleListItem" as const,
          content: `Toggle item ${index + 1}`,
        })),
        ...Array.from({ length: 48 }, (_, index) => ({
          type: "numberedListItem" as const,
          props: index === 0 ? { start: 7 } : {},
          content: `Numbered item ${index + 1}`,
        })),
        ...Array.from({ length: 30 }, (_, index) => ({
          type: "heading" as const,
          props: { level: 2 as const },
          content: `Heading ${index + 1}`,
        })),
        ...Array.from({ length: 12 }, () => ({
          type: "divider" as const,
        })),
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "table" as const,
          content: {
            type: "tableContent" as const,
            rows: [
              { cells: [`Header ${index + 1}`, "Value"] },
              { cells: ["Row", `${index + 1}`] },
            ],
          },
        })),
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "image" as const,
          props: { url: `https://example.com/image-${index + 1}.png` },
        })),
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "file" as const,
          props: {
            name: `file-${index + 1}.txt`,
            url: `https://example.com/file-${index + 1}.txt`,
          },
        })),
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "audio" as const,
          props: { url: `https://example.com/audio-${index + 1}.mp3` },
        })),
        ...Array.from({ length: 12 }, (_, index) => ({
          type: "video" as const,
          props: { url: `https://example.com/video-${index + 1}.mp4` },
        })),
      ],
    });
    const expected = editor.blocksToMarkdownLossy(editor.document);
    const firstListBoundary = expected.indexOf("\n\n* Bullet item 1");
    expect(firstListBoundary).toBeGreaterThan(0);
    const serialize = vi.spyOn(editor, "blocksToMarkdownLossy");

    await expect(serializeMarkdown(editor, editor.document)).resolves.toBe(
      expected,
    );
    expect(
      Math.max(...serialize.mock.calls.map(([blocks]) => blocks?.length ?? 0)),
    ).toBeLessThanOrEqual(24);
  });

  it("round-trips hard breaks inside Markdown table cells", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "table",
          content: {
            type: "tableContent",
            headerRows: 1,
            rows: [
              { cells: ["Key", "Description"] },
              { cells: ["welcome", "First line\nSecond line"] },
            ],
          },
        },
      ],
    });

    const serialized = await serializeMarkdown(editor, editor.document);
    const reopenedBlocks = await parseMarkdown(editor, serialized);
    const legacyBrokenSource = serialized.replace(
      "First line<br>Second line",
      "First line\\\nSecond line",
    );
    const repairedLegacyBlocks = await parseMarkdown(
      editor,
      legacyBrokenSource,
    );

    expect(serialized).toContain("First line<br>Second line");
    expect(serialized).not.toContain("First line\\\nSecond line");
    expect(repairMarkdownSourceBeforeParse(legacyBrokenSource)).toBe(
      serialized,
    );
    expect(reopenedBlocks).toHaveLength(1);
    expect(repairedLegacyBlocks).toHaveLength(1);
    expect(repairedLegacyBlocks[0].type).toBe(reopenedBlocks[0].type);
    expect(repairedLegacyBlocks[0].content).toEqual(reopenedBlocks[0].content);
    expect(reopenedBlocks[0]).toMatchObject({
      type: "table",
      content: {
        rows: [
          {
            cells: [
              { content: [{ text: "Key" }] },
              { content: [{ text: "Description" }] },
            ],
          },
          {
            cells: [
              { content: [{ text: "welcome" }] },
              { content: [{ text: "First line\nSecond line" }] },
            ],
          },
        ],
      },
    });
  });

  it("maps GFM table alignment markers to BlockNote table cells", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const source = [
      "| Name | Amount | Notes |",
      "| :--- | ---: | :---: |",
      "| Apple | 2 | Keep |",
    ].join("\n");

    const blocks = await parseMarkdown(editor, `${source}\n`);

    expect(blocks[0].type).toBe("table");
    if (blocks[0].type !== "table") throw new Error("Expected table");
    expect(
      blocks[0].content.rows[0].cells.map((cell) =>
        Array.isArray(cell) ? "left" : cell.props.textAlignment,
      ),
    ).toEqual(["left", "right", "center"]);

    editor.replaceBlocks(editor.document, blocks);
    const alignments: string[] = [];
    editor.prosemirrorState.doc.descendants((node) => {
      if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
        alignments.push(node.attrs.textAlignment);
      }
    });

    expect(alignments).toEqual([
      "left",
      "right",
      "center",
      "left",
      "right",
      "center",
    ]);
    const baseline = await serializeMarkdown(editor, editor.document);
    expect(baseline).toMatch(/\| -+: \| :-+: \|/);
    const table = editor.document[0];
    if (table.type !== "table") throw new Error("Expected table");
    const content = structuredClone(table.content);
    for (const row of content.rows) {
      const cell = row.cells[1];
      if (Array.isArray(cell)) throw new Error("Expected styled cell");
      cell.props.textAlignment = "center";
    }
    editor.updateBlock(table, { content });
    const edited = await serializeMarkdown(editor, editor.document);
    expect(edited).not.toBe(baseline);
    const saved = preserveMarkdownSource(`${source}\n`, baseline, edited);
    const reopened = await parseMarkdown(editor, saved);
    if (reopened[0].type !== "table") throw new Error("Expected table");
    expect(
      reopened[0].content.rows[0].cells.map((cell) =>
        Array.isArray(cell) ? "left" : cell.props.textAlignment,
      ),
    ).toEqual(["left", "center", "center"]);
  });

  it("preserves distinct paragraphs across Markdown serialization and reopening", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "First" },
        { type: "paragraph", content: "Second" },
        { type: "paragraph", content: "Third" },
      ],
    });

    const serialized = await serializeMarkdown(editor, editor.document);
    expect(serialized).toBe("First\n\nSecond\n\nThird\n");
    const reopenedBlocks = await parseMarkdown(editor, serialized);
    expect(reopenedBlocks.map((block) => block.type)).toEqual([
      "paragraph",
      "paragraph",
      "paragraph",
    ]);
    await expect(serializeMarkdown(editor, reopenedBlocks)).resolves.toBe(
      serialized,
    );
  });

  it("keeps paragraph boundaries when preserving source after a rich edit", async () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const source = "one\n\ntwo\n";
    editor.replaceBlocks(editor.document, await parseMarkdown(editor, source));
    const baseline = await serializeMarkdown(editor, editor.document);
    editor.updateBlock(editor.document[0], { content: "one edited" });
    const edited = await serializeMarkdown(editor, editor.document);
    const saved = preserveMarkdownSource(source, baseline, edited);
    expect(saved).toBe("one edited\n\ntwo\n");
    expect(await parseMarkdown(editor, saved)).toHaveLength(2);
    expect(new MarkdownIt().render(saved)).toBe(
      "<p>one edited</p>\n<p>two</p>\n",
    );
  });

  it("separates adjacent tables for standard GFM consumers", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        createMarkdownTableTestBlock(),
        createMarkdownTableTestBlock(),
      ],
    });

    const blocknoteSerialized = editor.blocksToMarkdownLossy(editor.document);
    const serialized = await serializeMarkdown(editor, editor.document);
    const blocknoteRendered = new MarkdownIt().render(blocknoteSerialized);
    const rendered = new MarkdownIt().render(serialized);
    const reopenedBlocks = await parseMarkdown(editor, serialized);
    const compactSource = [
      "| 2 | 32 | 434324234234234 | 4324 |",
      "| --- | --- | --- | --- |",
      "| 111 | 232323 | 23423 | 42344234 |",
      "| aa | 234234234234 | 423424324 | 22 |",
      "",
    ].join("\n");
    const firstTableBaseline = editor.blocksToMarkdownLossy([
      editor.document[0],
    ]);
    const preserved = preserveMarkdownSource(
      compactSource,
      firstTableBaseline,
      serialized,
    );
    const preservedRendered = new MarkdownIt().render(preserved);
    const joinedLegacySource = serialized.replace(/\n\n(?=\|\s*2\s*\|)/u, "\n");
    const repairedLegacySource = preserveMarkdownSource(
      joinedLegacySource,
      serialized,
      serialized,
    );

    expect(blocknoteRendered.match(/<table>/gu)).toHaveLength(2);
    expect(serialized).toMatch(/\|\s*aa\s*\|[^\n]*\n\n\|\s*2\s*\|/u);
    expect(rendered.match(/<table>/gu)).toHaveLength(2);
    expect(preservedRendered.match(/<table>/gu)).toHaveLength(2);
    expect(
      new MarkdownIt().render(joinedLegacySource).match(/<table>/gu),
    ).toHaveLength(1);
    expect(repairedLegacySource).toBe(serialized);
    expect(
      new MarkdownIt().render(repairedLegacySource).match(/<table>/gu),
    ).toHaveLength(2);
    expect(reopenedBlocks.map((block) => block.type)).toEqual([
      "table",
      "table",
    ]);
  });

  it("separates a paragraph following a table for standard GFM consumers", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "2" },
        createMarkdownTableTestBlock(),
        { type: "paragraph", content: "2" },
        createMarkdownTableTestBlock(),
      ],
    });
    const serialized = await serializeMarkdown(editor, editor.document);
    const joinedLegacySource = serialized.replace(
      /\n\n(2\n\n(?=\|\s*2\s*\|))/u,
      "\n$1",
    );
    const repairedLegacySource = preserveMarkdownSource(
      joinedLegacySource,
      serialized,
      serialized,
    );
    const brokenRendered = new MarkdownIt().render(joinedLegacySource);
    const repairedRendered = new MarkdownIt().render(repairedLegacySource);

    expect(brokenRendered.match(/<p>/gu)).toHaveLength(1);
    expect(brokenRendered.match(/<tr>/gu)).toHaveLength(7);
    expect(repairedLegacySource).toBe(serialized);
    expect(repairedRendered.match(/<p>/gu)).toHaveLength(2);
    expect(repairedRendered.match(/<tr>/gu)).toHaveLength(6);
  });

  it("repairs legacy joined table source before reopening", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        createMarkdownTableTestBlock(),
        createMarkdownTableTestBlock(),
      ],
    });
    const serialized = await serializeMarkdown(editor, editor.document);
    const joinedLegacySource = serialized.replace(/\n\n(?=\|\s*2\s*\|)/u, "\n");

    const reopenedBlocks = await parseMarkdown(editor, joinedLegacySource);

    expect(reopenedBlocks.map((block) => block.type)).toEqual([
      "table",
      "table",
    ]);
  });

  it("repairs a legacy paragraph boundary after a table before reopening", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "2" },
        createMarkdownTableTestBlock(),
        { type: "paragraph", content: "2" },
        createMarkdownTableTestBlock(),
      ],
    });
    const serialized = await serializeMarkdown(editor, editor.document);
    const joinedLegacySource = serialized.replace(
      /\n\n(2\n\n(?=\|\s*2\s*\|))/u,
      "\n$1",
    );

    const reopenedBlocks = await parseMarkdown(editor, joinedLegacySource);

    expect(reopenedBlocks.map((block) => block.type)).toEqual([
      "paragraph",
      "table",
      "paragraph",
      "table",
    ]);
  });

  it("serializes a long quote-owned list in bounded batches", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "quote",
          content: "Quoted list",
          children: Array.from({ length: 60 }, (_, index) => ({
            type: "bulletListItem" as const,
            content: `Quoted item ${index + 1}`,
          })),
        },
      ],
    });
    const quote = editor.document[0];
    const quoteMarkdown = editor.blocksToMarkdownLossy([
      { ...quote, children: [] },
    ]);
    const listMarkdown = editor.blocksToMarkdownLossy(quote.children);
    const expected = `${quoteMarkdown.trimEnd()}\n>\n${listMarkdown
      .trimEnd()
      .split("\n")
      .map((line) => `> ${line.replace(/^([ \t]*)[-+*]([ \t]+)/u, "$1-$2")}`)
      .join("\n")}\n`;
    const serialize = vi.spyOn(editor, "blocksToMarkdownLossy");

    await expect(serializeMarkdown(editor, editor.document)).resolves.toBe(
      expected,
    );
    expect(
      Math.max(...serialize.mock.calls.map(([blocks]) => blocks?.length ?? 0)),
    ).toBeLessThanOrEqual(24);
  });

  it("undoes one completed bullet list item at a time", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    typeString(editor, "* ");
    typeString(editor, "a");
    pressKey(editor, "Enter");
    typeString(editor, "b");
    pressKey(editor, "Enter");
    typeString(editor, "c");

    expect(editor.undo()).toBe(true);
    expect(getDocumentSummary(editor)).toEqual([
      { type: "bulletListItem", text: "a" },
      { type: "bulletListItem", text: "b" },
    ]);

    expect(editor.undo()).toBe(true);
    expect(getDocumentSummary(editor)).toEqual([
      { type: "bulletListItem", text: "a" },
    ]);
  });

  it("converts typed markdown inline code after Chinese text into styled text", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    typeString(editor, "直接输入`测试`");

    expect(getInlineText(editor.document[0])).toBe("直接输入测试");
    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "直接输入",
        styles: {},
      },
      {
        type: "text",
        text: "测试",
        styles: {
          code: true,
        },
      },
    ]);
    expect(
      container.querySelector(
        ".bn-editor code:not(.editor-code-block__content)",
      )?.textContent,
    ).toBe("测试");
  });

  it("keeps a literal backtick inside double-backtick inline code while typing", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    typeString(editor, "前 ``a`b`` 后");

    expect(editor.document[0].content).toEqual([
      { type: "text", text: "前 ", styles: {} },
      { type: "text", text: "a`b", styles: { code: true } },
      { type: "text", text: " 后", styles: {} },
    ]);
    expect(await serializeMarkdown(editor, editor.document)).toBe(
      "前 ``a`b`` 后\n",
    );
  });

  it("normalizes a pasted double-backtick code span without losing its inner backtick", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    const view = editor.prosemirrorView;
    view.dispatch(view.state.tr.insertText("前 ``a`b`` 后"));

    expect(editor.document[0].content).toEqual([
      { type: "text", text: "前 ", styles: {} },
      { type: "text", text: "a`b", styles: { code: true } },
      { type: "text", text: " 后", styles: {} },
    ]);
  });

  it("converts keyboard-entered markdown inline code into styled text", async () => {
    setupMatchMedia();
    const user = userEvent.setup();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    editor.focus();
    await user.keyboard("`test`");

    await waitFor(() => {
      expect(editor.document[0].content).toEqual([
        {
          type: "text",
          text: "test",
          styles: {
            code: true,
          },
        },
      ]);
      expect(
        container.querySelector(
          ".bn-editor code:not(.editor-code-block__content)",
        )?.textContent,
      ).toBe("test");
    });
  });

  it("keeps mixed CJK and ASCII inline code in one visual style", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "测试aa22",
              styles: {
                code: true,
              },
            },
          ],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    expect(
      container.querySelector(
        ".bn-editor code:not(.editor-code-block__content)",
      )?.textContent,
    ).toBe("测试aa22");
    expect(container.querySelector(".editor-inline-code__latin-content")).toBe(
      null,
    );
  });

  it("normalizes inline code markers inserted outside input rules", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    const view = editor.prosemirrorView;
    view.dispatch(view.state.tr.insertText("`test`"));

    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "test",
        styles: {
          code: true,
        },
      },
    ]);
  });

  it("normalizes edited inline code markers in large documents", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "x".repeat(6100) },
        { type: "paragraph", content: "" },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[1].id, "start");
    const view = editor.prosemirrorView;
    view.dispatch(view.state.tr.insertText("`测试test2`"));

    expect(editor.document[1].content).toEqual([
      {
        type: "text",
        text: "测试test2",
        styles: {
          code: true,
        },
      },
    ]);
  });

  it("normalizes character-by-character inline code input in large documents", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "x".repeat(6100) },
        { type: "paragraph", content: "" },
        { type: "bulletListItem", content: "List" },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[1].id, "start");
    typeString(editor, "`2323`");

    expect(editor.document[1].content).toEqual([
      { type: "text", text: "2323", styles: { code: true } },
    ]);
    expect(container.querySelector("code")?.textContent).toBe("2323");
  });

  it("normalizes browser keyboard inline code input in large paragraphs and lists", async () => {
    setupMatchMedia();
    const user = userEvent.setup();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "x".repeat(62000) },
        { type: "bulletListItem", content: "" },
        { type: "paragraph", content: "" },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[1].id, "start");
    editor.focus();
    await user.keyboard("`232`");
    editor.setTextCursorPosition(editor.document[2].id, "start");
    await user.keyboard("`233`");

    expect(editor.document[1].content).toEqual([
      { type: "text", text: "232", styles: { code: true } },
    ]);
    expect(editor.document[2].content).toEqual([
      { type: "text", text: "233", styles: { code: true } },
    ]);
    expect(
      Array.from(
        container.querySelectorAll("code"),
        (code) => code.textContent,
      ),
    ).toEqual(["232", "233"]);
  });

  it("renders standalone inline code after loading a large markdown file", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const markdown = `${"x".repeat(6100)}\n\n${"`23`"}`;
    const blocks = await parseMarkdown(editor, markdown);

    editor.replaceBlocks(editor.document, blocks);

    expect(editor.document.at(-1)?.content).toEqual([
      {
        type: "text",
        text: "23",
        styles: { code: true },
      },
    ]);
    expect(container.querySelector("code")?.textContent).toBe("23");
  });

  it("renders inline code before a trailing empty list marker in a large file", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const markdown = `${"x".repeat(6100)}\n\n${"`2323`"}\n\n*`;
    const blocks = await parseMarkdown(editor, markdown);

    editor.replaceBlocks(editor.document, blocks);

    expect(editor.document.at(-2)?.content).toEqual([
      { type: "text", text: "2323", styles: { code: true } },
    ]);
    expect(container.querySelector("code")?.textContent).toBe("2323");
  });

  it("renders every trailing inline code after a large markdown body", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const markdown = [
      "x".repeat(62000),
      "",
      "`2323`",
      "",
      "* `232`",
      "",
      "",
      "",
      "`233`",
    ].join("\n");
    const blocks = await parseMarkdown(editor, markdown);

    editor.replaceBlocks(editor.document, blocks);

    expect(editor.document.slice(-3).map((block) => block.content)).toEqual([
      [{ type: "text", text: "2323", styles: { code: true } }],
      [{ type: "text", text: "232", styles: { code: true } }],
      [{ type: "text", text: "233", styles: { code: true } }],
    ]);
    expect(
      Array.from(
        container.querySelectorAll("code"),
        (code) => code.textContent,
      ),
    ).toEqual(["2323", "232", "233"]);
  });

  it("normalizes stale inline code markers while replacing a large document", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "before" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.replaceBlocks(editor.document, [
      { type: "paragraph", content: "x".repeat(6100) },
      { type: "paragraph", content: "`23`" },
    ]);

    expect(editor.document.at(-1)?.content).toEqual([
      { type: "text", text: "23", styles: { code: true } },
    ]);
    expect(container.querySelector("code")?.textContent).toBe("23");
  });

  it("defers inline code normalization until composition has finished", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;

    view.dom.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    view.dispatch(view.state.tr.insertText("`候选`", 3));
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "`候选`", styles: {} },
    ]);
    view.dispatch(view.state.tr.insertText("`确认`", 3, 7));
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "`确认`", styles: {} },
    ]);

    view.dom.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    await waitFor(() =>
      expect(editor.document[0].content).toEqual([
        { type: "text", text: "确认", styles: { code: true } },
      ]),
    );
  });

  it.each(["候选", "`候选", ""])(
    "keeps a cancelled inline code candidate as plain text (%j)",
    async (text) => {
      setupMatchMedia();
      const editor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [{ type: "paragraph", content: "" }],
      });
      render(createElement(BlockNoteView, { editor }));
      const view = editor.prosemirrorView;
      view.dom.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      view.dispatch(view.state.tr.insertText("`候选`", 3));
      view.dispatch(view.state.tr.insertText(text, 3, 7));
      view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true }),
      );
      const editing = view.state.plugins.find(
        (plugin) => plugin.key === "editor-inline-code-editing$",
      )!;
      await waitFor(() =>
        expect(editing.getState(view.state)).toMatchObject({
          isComposing: false,
        }),
      );
      expect(editor.document[0].content).toEqual(
        text ? [{ type: "text", text, styles: {} }] : [],
      );
      const normalizer = view.state.plugins.find(
        (plugin) => plugin.key === "editor-inline-code-normalizer$",
      )!;
      expect(normalizer.getState(view.state)).toBeNull();
    },
  );

  it("only rechecks inline markers when the document changes between pane restores", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "plain text" }],
    });
    render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    const first = vi.spyOn(view.state.doc, "descendants");
    normalizeInlineCodeMarkers(editor);
    normalizeInlineCodeMarkers(editor);
    expect(first).toHaveBeenCalledOnce();
    first.mockRestore();

    view.dispatch(view.state.tr.insertText("more "));
    const next = vi.spyOn(view.state.doc, "descendants");
    normalizeInlineCodeMarkers(editor);
    expect(next).toHaveBeenCalledOnce();
    next.mockRestore();
  });

  it("normalizes stale inline code markers already held by an editor session", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "`stale`" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    expect(container.querySelector("code")).toBe(null);
    normalizeInlineCodeMarkers(editor);

    expect(editor.document[0].content).toEqual([
      { type: "text", text: "stale", styles: { code: true } },
    ]);
    expect(container.querySelector("code")?.textContent).toBe("stale");
  });

  it("clears inline code editing state when replacing the whole document", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, inlineCodePosition + 2),
      ),
    );
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);

    editor.replaceBlocks(editor.document, [
      {
        type: "paragraph",
        content: [{ type: "text", text: "next", styles: { code: true } }],
      },
    ]);
    clearInlineCodeEditingState(editor);

    expect(container.querySelector("code")?.textContent).toBe("next");
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);
  });

  it("keeps inline code active when deleting from its content end", async () => {
    setupMatchMedia();
    const user = userEvent.setup();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "test",
              styles: {
                code: true,
              },
            },
          ],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "end");
    editor.focus();
    await user.keyboard("{Backspace}");

    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "tes",
        styles: {
          code: true,
        },
      },
    ]);

    await user.keyboard("{Backspace}");

    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "te",
        styles: {
          code: true,
        },
      },
    ]);
  });

  it.each(["input", "textarea", "contenteditable"])(
    "does not steal typing or arrow keys from an external %s after inline code blur",
    (type) => {
      const { editor, inlineCodePosition, view } = renderInlineCodeTestEditor();
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, inlineCodePosition + 2),
        ),
      );
      editor.focus();
      const field = document.createElement(
        type === "contenteditable" ? "div" : type,
      );
      if (type === "contenteditable") {
        field.contentEditable = "true";
        field.tabIndex = 0;
      }
      document.body.append(field);
      try {
        field.focus();
        const selection = view.state.selection;
        const input = new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: "x",
        });
        field.dispatchEvent(input);
        const arrow = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "ArrowLeft",
        });
        field.dispatchEvent(arrow);
        expect(input.defaultPrevented).toBe(false);
        expect(arrow.defaultPrevented).toBe(false);
        expect(view.state.selection.eq(selection)).toBe(true);
        expect(getInlineText(editor.document[0])).toBe("test");
      } finally {
        field.remove();
      }
    },
  );

  it("does not steal text input from a second rich editor", () => {
    const first = renderInlineCodeTestEditor();
    first.view.dispatch(
      first.view.state.tr.setSelection(
        TextSelection.create(
          first.view.state.doc,
          first.inlineCodePosition + 2,
        ),
      ),
    );
    first.editor.focus();
    const second = renderInlineCodeTestEditor();
    second.view.dispatch(
      second.view.state.tr.setSelection(
        TextSelection.create(
          second.view.state.doc,
          second.inlineCodePosition + 2,
        ),
      ),
    );
    second.editor.focus();
    second.view.dom.dispatchEvent(
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: "x",
      }),
    );
    expect(getInlineText(first.editor.document[0])).toBe("test");
    expect(getInlineText(second.editor.document[0])).toBe("texst");
  });

  it.each(["😀", "👨‍👩‍👧‍👦", "e\u0301"])(
    "moves and deletes the complete visible inline code character %s",
    (character) => {
      const { editor, inlineCodePosition, view } = renderInlineCodeTestEditor();
      editor.updateBlock(editor.document[0], {
        content: [
          { type: "text", text: `a${character}b`, styles: { code: true } },
        ],
      });
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, inlineCodePosition + 1),
        ),
      );
      editor.focus();
      pressKey(editor, "ArrowRight");
      expect(view.state.selection.from).toBe(
        inlineCodePosition + 1 + character.length,
      );
      pressKey(editor, "ArrowLeft");
      expect(view.state.selection.from).toBe(inlineCodePosition + 1);
      pressKey(editor, "ArrowRight");
      pressKey(editor, "Backspace");
      expect(editor.document[0].content).toEqual([
        { type: "text", text: "ab", styles: { code: true } },
      ]);
    },
  );

  it("keeps typing inside code when an arrow reaches the content end before the closing marker", () => {
    const { editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor(" trailing");
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, inlineCodePosition + 3),
      ),
    );
    editor.focus();
    pressKey(editor, "ArrowRight");
    simulateTextInput(editor, "x");
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "testx", styles: { code: true } },
      { type: "text", text: " trailing", styles: {} },
    ]);
  });

  it("selects a complete inline code word across the caret widget on double click", () => {
    const { container, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, inlineCodePosition + 2),
      ),
    );
    vi.spyOn(view, "posAtCoords").mockReturnValue({
      inside: -1,
      pos: inlineCodePosition + 1,
    });
    fireEvent.doubleClick(container.querySelector("code")!);
    expect(view.state.selection.from).toBe(inlineCodePosition);
    expect(view.state.selection.to).toBe(inlineCodePosition + 4);
  });

  it("uses native text hit testing without measuring every inline code character", () => {
    const { container, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const code = container.querySelector("code")!;
    vi.spyOn(view, "posAtCoords").mockReturnValue({
      inside: -1,
      pos: inlineCodePosition,
    });
    Object.defineProperty(document, "caretPositionFromPoint", {
      configurable: true,
      value: () => ({
        offsetNode: document
          .createTreeWalker(code, NodeFilter.SHOW_TEXT)
          .nextNode(),
        offset: 2,
      }),
    });
    const measure = vi.spyOn(Range.prototype, "getBoundingClientRect");
    try {
      code.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
      document.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
      expect(view.state.selection.from).toBe(inlineCodePosition + 2);
      expect(measure).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, "caretPositionFromPoint");
    }
  });

  it("expands Vditor-style markers only while the native cursor is in code", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, inlineCodePosition + 2),
      ),
    );
    editor.focus();

    const inlineCode = container.querySelector("code");
    expect(
      container.querySelectorAll(".editor-inline-code__editing-start"),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-end"),
    ).toHaveLength(1);
    expect(
      Array.from(
        container.querySelectorAll(".editor-inline-code__editing-marker"),
        (marker) => marker.textContent,
      ),
    ).toEqual(["`", "`"]);
    expect(inlineCode?.textContent).toBe("test");
    expect(inlineCode?.querySelector(".editor-inline-code__marker")).toBe(null);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
    expect(
      container.querySelector(
        ".editor-inline-code__closing-boundary, .editor-inline-code__outside-caret-gap, .editor-inline-code__editing-caret-before, .editor-inline-code__editing-caret-after",
      ),
    ).toBe(null);
    const editingCaret = container.querySelector(
      ".editor-inline-code__editing-caret",
    );
    expect(editingCaret).not.toBe(null);
    expect(view.posAtDOM(editingCaret as Node, 0)).toBe(inlineCodePosition + 2);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, inlineCodePosition + 3),
      ),
    );
    const movedCaret = container.querySelector(
      ".editor-inline-code__editing-caret",
    );
    expect(movedCaret).not.toBe(null);
    expect(view.posAtDOM(movedCaret as Node, 0)).toBe(inlineCodePosition + 3);
  });

  it("keeps complete editing markers around styled code fragments in a large document", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "x".repeat(62000) },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "123", styles: { code: true } },
            {
              type: "text",
              text: "中文",
              styles: { bold: true, code: true },
            },
            { type: "text", text: "abc", styles: { code: true } },
          ],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codeStart: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (!node.isText || node.text !== "123") return true;
      codeStart = position;
      return false;
    });
    if (codeStart === undefined) throw new Error("Expected inline code start");

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, codeStart + 4),
      ),
    );
    editor.focus();

    expect(
      container.querySelectorAll(".editor-inline-code__editing-content").length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-start"),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-end"),
    ).toHaveLength(1);
    expect(
      Array.from(
        container.querySelectorAll(".editor-inline-code__editing-marker"),
        (marker) => marker.textContent,
      ),
    ).toEqual(["`", "`"]);
    expect(
      container.querySelector(".editor-inline-code__editing-start")
        ?.textContent,
    ).toBe("1");
    expect(
      container.querySelector(".editor-inline-code__editing-end")?.textContent,
    ).toBe("c");
  });

  it("keeps the inline code editing state while its text is selected", () => {
    const { container, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const cursorPosition = inlineCodePosition + 1;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cursorPosition),
      ),
    );
    const inlineCode = container.querySelector("code");
    const codeClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(codeClick, "target", {
      configurable: true,
      value: inlineCode,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, cursorPosition, codeClick),
    );

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          inlineCodePosition + 1,
          inlineCodePosition + 3,
        ),
      ),
    );

    expect(view.state.selection.empty).toBe(false);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, inlineCodePosition + 3),
      ),
    );
    expect(
      container.querySelector(".editor-inline-code__editing-caret"),
    ).not.toBe(null);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-start"),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-end"),
    ).toHaveLength(1);
  });

  it("places the editing caret at the clicked inline code position", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const inlineCode = container.querySelector("code");
    const cursorPosition = inlineCodePosition + 3;
    expect(inlineCode).not.toBe(null);

    vi.spyOn(view, "posAtCoords").mockReturnValue({
      inside: -1,
      pos: cursorPosition,
    });
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          inlineCodePosition + 1,
          inlineCodePosition + 4,
        ),
      ),
    );
    const formattingToolbar = editor.getExtension(FormattingToolbarExtension);
    formattingToolbar?.store.setState(true);

    inlineCode?.dispatchEvent(
      new Event("pointerdown", { bubbles: true, cancelable: true }),
    );
    expect(formattingToolbar?.store.state).toBe(false);

    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 40,
      clientY: 20,
    });
    expect(inlineCode?.dispatchEvent(mouseDown)).toBe(false);

    // BlockNote 在 pointerup 时仍会看到旧的非空选区，并暂时重新打开格式菜单。
    document.dispatchEvent(
      new Event("pointerup", { bubbles: true, cancelable: true }),
    );
    expect(formattingToolbar?.store.state).toBe(true);

    const mouseUp = new MouseEvent("mouseup", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 40,
      clientY: 20,
    });
    expect(document.dispatchEvent(mouseUp)).toBe(false);
    expect(view.state.selection.from).toBe(cursorPosition);
    expect(view.state.selection.empty).toBe(true);
    expect(formattingToolbar?.store.state).toBe(false);

    const editingCaret = container.querySelector(
      ".editor-inline-code__editing-caret",
    );
    expect(editingCaret).not.toBe(null);
    expect(view.posAtDOM(editingCaret as Node, 0)).toBe(cursorPosition);

    const click = new MouseEvent("click", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 40,
      clientY: 20,
    });
    expect(inlineCode?.dispatchEvent(click)).toBe(false);
    expect(view.state.selection.from).toBe(cursorPosition);
  });

  it("maps clicks inside inline code from rendered text boundaries", () => {
    const { container, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const inlineCode = container.querySelector("code");
    expect(inlineCode).not.toBe(null);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, inlineCodePosition + 1),
      ),
    );
    const content = inlineCode?.querySelector(
      ".editor-inline-code__editing-content",
    );
    const textNode = content?.firstChild;
    expect(textNode?.nodeType).toBe(Node.TEXT_NODE);

    vi.spyOn(
      inlineCode as HTMLElement,
      "getBoundingClientRect",
    ).mockReturnValue({
      bottom: 30,
      height: 20,
      left: 100,
      right: 140,
      top: 10,
      width: 40,
      x: 100,
      y: 10,
      toJSON: () => ({}),
    });
    vi.spyOn(view, "posAtCoords").mockReturnValue({
      inside: -1,
      // 故意返回错误的代码首位，确保点击定位优先使用真实文本边界。
      pos: inlineCodePosition,
    });
    const rangeRect = vi
      .spyOn(Range.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Range) {
        const offset = this.startOffset;
        return {
          bottom: 30,
          height: 20,
          left: 100 + offset * 10,
          right: 100 + offset * 10,
          top: 10,
          width: 0,
          x: 100 + offset * 10,
          y: 10,
          toJSON: () => ({}),
        };
      });

    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 122,
      clientY: 20,
    });
    expect(inlineCode?.dispatchEvent(mouseDown)).toBe(false);

    const mouseUp = new MouseEvent("mouseup", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 122,
      clientY: 20,
    });
    expect(document.dispatchEvent(mouseUp)).toBe(false);

    expect(view.state.selection.from).toBeGreaterThan(inlineCodePosition);
    expect(view.state.selection.from).toBeLessThanOrEqual(
      inlineCodePosition + 4,
    );
    rangeRect.mockRestore();
  });

  it("scopes document pointer handling to the editor that owns the event", () => {
    const first = renderInlineCodeTestEditor();
    const second = renderInlineCodeTestEditor();
    const firstCode = first.container.querySelector("code");
    expect(firstCode).not.toBe(null);

    vi.spyOn(first.view, "posAtCoords").mockReturnValue({
      inside: -1,
      pos: first.inlineCodePosition + 2,
    });
    const secondSelection = second.view.state.selection.from;
    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 40,
      clientY: 20,
    });
    expect(firstCode?.dispatchEvent(mouseDown)).toBe(false);

    const mouseUp = new MouseEvent("mouseup", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 40,
      clientY: 20,
    });
    expect(document.dispatchEvent(mouseUp)).toBe(false);

    expect(first.view.state.selection.from).toBe(first.inlineCodePosition + 2);
    expect(second.view.state.selection.from).toBe(secondSelection);
    expect(
      second.container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);
  });

  it("keeps horizontal navigation when a widget reports body as the key target", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const code = container.querySelector("code");
    expect(code).not.toBe(null);
    vi.spyOn(view, "posAtCoords").mockReturnValue({
      inside: -1,
      pos: (codePosition as number) + 1,
    });
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (codePosition as number) + 1),
      ),
    );

    code?.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        button: 0,
        cancelable: true,
        clientX: 40,
        clientY: 20,
      }),
    );
    document.dispatchEvent(
      new MouseEvent("mouseup", {
        bubbles: true,
        button: 0,
        cancelable: true,
        clientX: 40,
        clientY: 20,
      }),
    );

    const firstLeft = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowLeft",
    });
    expect(document.body.dispatchEvent(firstLeft)).toBe(false);
    expect(view.state.selection.from).toBe(codePosition);

    const boundaryLeft = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowLeft",
    });
    expect(document.body.dispatchEvent(boundaryLeft)).toBe(false);
    expect(view.state.selection.from).toBe(codePosition);
    const openingMarker = container.querySelector(
      ".editor-inline-code__editing-marker--start",
    );
    const boundaryCaret = container.querySelector(
      ".editor-inline-code__editing-caret",
    );
    expect(openingMarker?.previousElementSibling).toBe(boundaryCaret);
  });

  it("places the caret at the code end from its trailing visual edge", () => {
    const { container, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const inlineCode = container.querySelector("code");
    const codeEnd = inlineCodePosition + 4;
    expect(inlineCode).not.toBe(null);

    vi.spyOn(
      inlineCode as HTMLElement,
      "getBoundingClientRect",
    ).mockReturnValue({
      bottom: 30,
      height: 20,
      left: 10,
      right: 80,
      top: 10,
      width: 70,
      x: 10,
      y: 10,
      toJSON: () => ({}),
    });
    vi.spyOn(view, "posAtCoords").mockReturnValue({
      inside: -1,
      pos: codeEnd + 1,
    });

    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 84,
      clientY: 20,
    });
    // 行尾空白位于收缩宽度的 editorView.dom 外，必须由 document 捕获后再映射回当前 view。
    expect(container.dispatchEvent(mouseDown)).toBe(false);

    const mouseUp = new MouseEvent("mouseup", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 84,
      clientY: 20,
    });
    expect(document.dispatchEvent(mouseUp)).toBe(false);
    expect(view.state.selection.from).toBe(codeEnd);
    expect(view.state.selection.empty).toBe(true);
    expect(
      container.querySelector(".editor-inline-code__editing-trailing-caret"),
    ).not.toBe(null);
    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );
  });

  it("maps the visual gap before inline code to its opening boundary", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [
            { type: "text", text: "prefix ", styles: {} },
            { type: "text", text: "code", styles: { code: true } },
          ],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const code = container.querySelector("code");
    expect(code).not.toBe(null);
    vi.spyOn(code as HTMLElement, "getBoundingClientRect").mockReturnValue({
      bottom: 30,
      height: 20,
      left: 40,
      right: 80,
      top: 10,
      width: 40,
      x: 40,
      y: 10,
      toJSON: () => ({}),
    });
    vi.spyOn(view, "posAtCoords").mockReturnValue({
      inside: -1,
      pos: codePosition as number,
    });

    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 30,
      clientY: 20,
    });
    expect(container.dispatchEvent(mouseDown)).toBe(false);
    const mouseUp = new MouseEvent("mouseup", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 30,
      clientY: 20,
    });
    expect(document.dispatchEvent(mouseUp)).toBe(false);

    expect(view.state.selection.from).toBe(codePosition);
    const openingMarker = container.querySelector(
      ".editor-inline-code__editing-marker--start",
    );
    const boundaryCaret = container.querySelector(
      ".editor-inline-code__editing-caret",
    );
    expect(openingMarker?.previousElementSibling).toBe(boundaryCaret);
  });

  it("keeps the caret visible when horizontal navigation reaches the code end", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const code = container.querySelector("code");
    const startPosition = inlineCodePosition + 1;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, startPosition),
      ),
    );
    const click = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(click, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, startPosition, click),
    );
    editor.focus();

    for (let index = 0; index < 3; index += 1) {
      view.dom.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "ArrowRight",
        }),
      );
    }

    const codeEnd = inlineCodePosition + 4;
    expect(view.state.selection.from).toBe(codeEnd);
    const trailingCaret = container.querySelector(
      ".editor-inline-code__editing-trailing-caret",
    );
    expect(trailingCaret).not.toBe(null);
    expect(
      view.posAtDOM(
        trailingCaret as Node,
        trailingCaret?.textContent?.length ?? 0,
      ),
    ).toBe(codeEnd);
  });

  it("keeps editing at the virtual position after the closing marker", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor(" 23232232222");
    const codeEnd = inlineCodePosition + 4;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, codeEnd))
        .setMeta("editor-inline-code-editing$", {
          activeRange: {
            from: inlineCodePosition,
            to: codeEnd,
          },
          openingBoundaryPosition: null,
          closingBoundaryPosition: null,
          isComposing: false,
          isBlurred: false,
          suppressedSelectionPosition: null,
        }),
    );
    editor.focus();
    const inlineCodePlugin = view.state.plugins.find(
      (plugin) => plugin.key === "editor-inline-code-editing$",
    );
    const moveRight = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowRight",
    });
    inlineCodePlugin?.props.handleKeyDown?.call(
      inlineCodePlugin,
      view,
      moveRight,
    );
    expect(view.state.selection.from).toBe(codeEnd);
    expect(
      container.querySelector(".editor-inline-code__editing-closing-boundary"),
    ).not.toBe(null);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);

    const moveLeft = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowLeft",
    });
    inlineCodePlugin?.props.handleKeyDown?.call(
      inlineCodePlugin,
      view,
      moveLeft,
    );

    expect(
      container.querySelector(".editor-inline-code__editing-closing-boundary"),
    ).toBe(null);
    expect(
      container.querySelector(".editor-inline-code__editing-trailing-caret"),
    ).not.toBe(null);
  });

  it("inserts plain text after the virtual closing boundary", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor(" trailing");
    const codeEnd = inlineCodePosition + 4;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, codeEnd))
        .setMeta("editor-inline-code-editing$", {
          activeRange: {
            from: inlineCodePosition,
            to: codeEnd,
          },
          openingBoundaryPosition: null,
          closingBoundaryPosition: null,
          isComposing: false,
          isBlurred: false,
          suppressedSelectionPosition: null,
        }),
    );
    editor.focus();

    view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "ArrowRight",
      }),
    );
    simulateTextInput(editor, "2");

    expect(editor.document[0].content).toEqual([
      { type: "text", text: "test", styles: { code: true } },
      { type: "text", text: "2 trailing", styles: {} },
    ]);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(0);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);
  });

  it("keeps the closing boundary after clicking and moving through inline code", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor(" trailing");
    const cursorPosition = inlineCodePosition + 2;
    const codeEnd = inlineCodePosition + 4;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cursorPosition),
      ),
    );
    const code = container.querySelector("code");
    expect(code).not.toBe(null);
    const click = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(click, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, cursorPosition, click),
    );
    editor.focus();

    for (let index = 0; index < 3; index += 1) {
      view.dom.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "ArrowRight",
        }),
      );
    }

    expect(view.state.selection.from).toBe(codeEnd);
    expect(
      container.querySelector(".editor-inline-code__editing-closing-boundary"),
    ).not.toBe(null);
  });

  it("moves through the content end before crossing the closing marker", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor(" trailing");
    const lastCharacterPosition = inlineCodePosition + 3;
    const codeEnd = inlineCodePosition + 4;
    const code = container.querySelector("code");
    expect(code).not.toBe(null);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, lastCharacterPosition),
      ),
    );
    const click = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(click, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, lastCharacterPosition, click),
    );
    editor.focus();

    pressKey(editor, "ArrowRight");

    expect(view.state.selection.from).toBe(codeEnd);
    expect(
      container.querySelector(".editor-inline-code__editing-closing-boundary"),
    ).toBe(null);
    pressKey(editor, "ArrowRight");
    expect(view.state.selection.from).toBe(codeEnd);
    expect(
      container.querySelector(".editor-inline-code__editing-closing-boundary"),
    ).not.toBe(null);
    expect(
      container.querySelector(".editor-inline-code__editing-trailing-caret"),
    ).not.toBe(null);
  });

  it("enters the closing boundary from a native code-end selection", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor(" trailing");
    const codeEnd = inlineCodePosition + 4;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, codeEnd)),
    );
    editor.focus();

    const inlineCodePlugin = view.state.plugins.find(
      (plugin) => plugin.key === "editor-inline-code-editing$",
    );
    inlineCodePlugin?.props.handleKeyDown?.call(
      inlineCodePlugin,
      view,
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "ArrowRight",
      }),
    );

    expect(
      container.querySelector(".editor-inline-code__editing-closing-boundary"),
    ).not.toBe(null);
  });

  it.each(["paragraph", "bulletListItem"] as const)(
    "types outside code when the visible caret is after its closing marker in a %s",
    (type) => {
      const { container, editor, inlineCodePosition, view } =
        renderInlineCodeTestEditor(" trailing");
      editor.updateBlock(editor.document[0], { type });
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, inlineCodePosition + 3),
        ),
      );
      const click = new MouseEvent("click", { bubbles: true, button: 0 });
      Object.defineProperty(click, "target", {
        value: container.querySelector("code"),
      });
      view.someProp("handleClick", (handler) =>
        handler(view, inlineCodePosition + 3, click),
      );
      editor.focus();
      pressKey(editor, "ArrowRight");
      pressKey(editor, "ArrowRight");
      expect(
        container.querySelector(
          ".editor-inline-code__editing-closing-boundary",
        ),
      ).not.toBeNull();
      typeString(editor, "12");
      expect(editor.document[0].content).toEqual([
        { type: "text", text: "test", styles: { code: true } },
        { type: "text", text: "12 trailing", styles: {} },
      ]);
      expect(view.state.selection.from).toBe(inlineCodePosition + 6);
    },
  );

  it.each(["", " trailing"])(
    "keeps a click on the closing marker outside code with suffix %j",
    (suffix) => {
      const { container, editor, inlineCodePosition, view } =
        renderInlineCodeTestEditor(suffix);
      view.dispatch(
        view.state.tr
          .setSelection(
            TextSelection.create(view.state.doc, inlineCodePosition + 2),
          )
          .setMeta("editor-inline-code-editing$", {
            activeRange: {
              from: inlineCodePosition,
              to: inlineCodePosition + 4,
            },
            openingBoundaryPosition: null,
            closingBoundaryPosition: null,
            isBlurred: false,
          }),
      );
      editor.focus();
      const marker = container.querySelector<HTMLElement>(
        ".editor-inline-code__editing-marker--end",
      )!;
      expect(marker).not.toBeNull();
      vi.spyOn(view, "posAtCoords").mockReturnValue({
        pos: inlineCodePosition + 4,
        inside: -1,
      });
      fireEvent.mouseDown(marker, { button: 0 });
      fireEvent.mouseUp(marker, { button: 0 });
      expect(view.state.selection.from).toBe(inlineCodePosition + 4);
      expect(
        container.querySelector(
          ".editor-inline-code__editing-closing-boundary",
        ),
      ).not.toBeNull();
      view.dom.dispatchEvent(new FocusEvent("blur"));
      view.dom.dispatchEvent(
        new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: "外",
        }),
      );
      expect(editor.document[0].content).toEqual([
        { type: "text", text: "test", styles: { code: true } },
        { type: "text", text: `外${suffix}`, styles: {} },
      ]);
    },
  );

  it.each(["ArrowLeft", "compositionstart"])(
    "respects the closing caret side when handling %s",
    (action) => {
      const { editor, inlineCodePosition, view } =
        renderInlineCodeTestEditor(" trailing");
      const end = inlineCodePosition + 4;
      view.dispatch(
        view.state.tr
          .setSelection(TextSelection.create(view.state.doc, end))
          .setMeta("editor-inline-code-editing$", {
            activeRange: { from: inlineCodePosition, to: end },
            openingBoundaryPosition: null,
            closingBoundaryPosition: end,
            isBlurred: false,
            isComposing: false,
          }),
      );
      editor.focus();
      if (action === "ArrowLeft") {
        pressKey(editor, action);
        simulateTextInput(editor, "X");
        expect(editor.document[0].content).toEqual([
          { type: "text", text: "testX", styles: { code: true } },
          { type: "text", text: " trailing", styles: {} },
        ]);
      } else {
        view.dom.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        );
        expect(
          view.state.storedMarks?.some(
            (mark) => mark.type === view.state.schema.marks.code,
          ),
        ).toBe(false);
        view.dispatch(view.state.tr.insertText("中文"));
        view.dom.dispatchEvent(
          new CompositionEvent("compositionend", { bubbles: true }),
        );
        expect(editor.document[0].content).toEqual([
          { type: "text", text: "test", styles: { code: true } },
          { type: "text", text: "中文 trailing", styles: {} },
        ]);
      }
    },
  );

  it("keeps inline code editing when End reaches the closing marker after blur", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const cursorPosition = inlineCodePosition + 2;
    const codeEnd = inlineCodePosition + 4;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, cursorPosition))
        .setMeta("editor-inline-code-editing$", {
          activeRange: {
            from: inlineCodePosition,
            to: codeEnd,
          },
          openingBoundaryPosition: null,
          isComposing: false,
          isBlurred: true,
          suppressedSelectionPosition: null,
        }),
    );
    view.dom.dispatchEvent(new FocusEvent("blur"));

    view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "End",
      }),
    );

    expect(view.state.selection.from).toBe(codeEnd);
    expect(
      container.querySelector(".editor-inline-code__editing-trailing-caret"),
    ).not.toBe(null);
    simulateTextInput(editor, "2");
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "test2", styles: { code: true } },
    ]);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
  });

  it.each(["Home", "End"])(
    "lets %s reach the visual line boundary outside a mixed inline code span",
    (key) => {
      setupMatchMedia();
      const editor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "before ", styles: {} },
              { type: "text", text: "code", styles: { code: true } },
              { type: "text", text: " after", styles: {} },
            ],
          },
        ],
      });
      render(createElement(BlockNoteView, { editor }));
      const view = editor.prosemirrorView;
      let codeStart: number | undefined;
      view.state.doc.descendants((node, from) => {
        if (node.isText && node.text === "code") codeStart = from;
        return true;
      });
      expect(codeStart).toBeTypeOf("number");
      const position = (codeStart as number) + 2;
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, position),
        ),
      );

      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
      });
      view.dom.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(view.state.selection.from).toBe(position);
    },
  );

  it.each(["Home", "End"])(
    "keeps native %s movement within a wrapped inline code line",
    (key) => {
      const { view } = renderInlineCodeTestEditor();
      vi.spyOn(view, "endOfTextblock").mockReturnValue(false);
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
      });

      view.dom.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
    },
  );

  it("clears inline code markers when native keyboard selection leaves the focused code", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
        { type: "paragraph", content: "plain" },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    const positions = new Map<string, number>();
    view.state.doc.descendants((node, from) => {
      if (node.isText && node.text) positions.set(node.text, from);
      return true;
    });
    const codeStart = positions.get("code");
    const plainStart = positions.get("plain");
    expect(codeStart).toBeTypeOf("number");
    expect(plainStart).toBeTypeOf("number");
    view.dispatch(
      view.state.tr
        .setSelection(
          TextSelection.create(view.state.doc, (codeStart as number) + 2),
        )
        .setMeta("editor-inline-code-editing$", {
          activeRange: { from: codeStart, to: (codeStart as number) + 4 },
          openingBoundaryPosition: null,
          closingBoundaryPosition: null,
          isComposing: false,
          isBlurred: false,
          suppressedSelectionPosition: null,
        }),
    );
    view.focus();
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (plainStart as number) + 2),
      ),
    );

    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);
  });

  it.each(["textInput", "beforeinput"])(
    "converts a bullet prefix before inline code through %s",
    (inputMode) => {
      const { editor, inlineCodePosition, view } = renderInlineCodeTestEditor();
      view.dispatch(
        view.state.tr
          .setSelection(
            TextSelection.create(view.state.doc, inlineCodePosition),
          )
          .setMeta("editor-inline-code-editing$", {
            activeRange: {
              from: inlineCodePosition,
              to: inlineCodePosition + 4,
            },
            openingBoundaryPosition: inlineCodePosition,
            closingBoundaryPosition: null,
            isComposing: false,
            isBlurred: false,
            suppressedSelectionPosition: null,
          }),
      );
      for (const text of ["-", " "]) {
        if (inputMode === "beforeinput") {
          view.dom.dispatchEvent(
            new InputEvent("beforeinput", {
              inputType: "insertText",
              data: text,
              bubbles: true,
              cancelable: true,
            }),
          );
        } else {
          simulateTextInput(editor, text);
        }
      }
      expect(editor.document[0].type).toBe("bulletListItem");
      expect(editor.document[0].content).toEqual([
        { type: "text", text: "test", styles: { code: true } },
      ]);
    },
  );

  it.each([0, 1])(
    "composes plain text before the opening marker with native offset %s",
    (offset) => {
      const { editor, inlineCodePosition, view } = renderInlineCodeTestEditor();
      view.dispatch(
        view.state.tr
          .setSelection(
            TextSelection.create(view.state.doc, inlineCodePosition + offset),
          )
          .setMeta("editor-inline-code-editing$", {
            activeRange: {
              from: inlineCodePosition,
              to: inlineCodePosition + 4,
            },
            openingBoundaryPosition: inlineCodePosition,
            closingBoundaryPosition: null,
            isComposing: false,
            isBlurred: false,
            suppressedSelectionPosition: null,
          }),
      );
      view.dom.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      expect(view.state.selection.from).toBe(inlineCodePosition);
      view.dispatch(view.state.tr.insertText("中文"));
      expect(editor.document[0].content).toEqual([
        { type: "text", text: "中文", styles: {} },
        { type: "text", text: "test", styles: { code: true } },
      ]);
    },
  );

  it("uses the native caret while composing text inside inline code", async () => {
    const { container, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const cursorPosition = inlineCodePosition + 2;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cursorPosition),
      ),
    );

    const inlineCode = container.querySelector("code");
    expect(
      container.querySelector(".editor-inline-code__editing-caret"),
    ).not.toBe(null);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);

    inlineCode?.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    expect(view.dom).toHaveClass("editor-inline-code--composing");
    expect(
      container.querySelector(".editor-inline-code__composing-content"),
    ).not.toBe(null);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-start"),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-end"),
    ).toHaveLength(1);
    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );
    const markers = Array.from(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    );
    expect(markers).toHaveLength(2);

    // 真实输入法会在候选词确认前连续更新文档，不能只测试开始和结束事件。
    for (const text of ["c", "cc", "测试"]) {
      const from = inlineCodePosition + 2;
      const to = view.state.selection.from;
      view.dispatch(view.state.tr.insertText(text, from, to));
      expect(
        Array.from(
          container.querySelectorAll(".editor-inline-code__editing-marker"),
        ),
      ).toEqual(markers);
      expect(
        container.querySelector("code .editor-inline-code__editing-marker"),
      ).toBeNull();
      expect(
        container.querySelector(".editor-inline-code__composing-content"),
      ).not.toBeNull();
      for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
        const selection = view.state.selection;
        const event = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          isComposing: true,
        });
        view.dom.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(view.state.selection.eq(selection)).toBe(true);
      }
    }

    view.dom.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    await new Promise((resolve) => window.setTimeout(resolve, 35));

    expect(
      container.querySelector(".editor-inline-code__composing-content"),
    ).toBe(null);
    expect(view.dom).not.toHaveClass("editor-inline-code--composing");
    expect(
      container.querySelector(".editor-inline-code__editing-caret"),
    ).not.toBe(null);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-start"),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-end"),
    ).toHaveLength(1);
  });

  it("restarts a mouse selection inside already selected inline code", () => {
    const { container, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const inlineCode = container.querySelector("code");
    expect(inlineCode).not.toBe(null);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          inlineCodePosition + 1,
          inlineCodePosition + 4,
        ),
      ),
    );
    vi.spyOn(view, "posAtCoords")
      .mockReturnValueOnce({
        inside: -1,
        pos: inlineCodePosition + 3,
      })
      .mockReturnValue({
        inside: -1,
        pos: inlineCodePosition + 1,
      });

    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 40,
      clientY: 20,
    });
    Object.defineProperty(mouseDown, "target", {
      configurable: true,
      value: inlineCode,
    });
    expect(inlineCode?.dispatchEvent(mouseDown)).toBe(false);

    // 按下阶段不改写 DOM，避免浏览器尚未建立拖动手势时插入光标节点。
    expect(view.state.selection.empty).toBe(false);

    const dragStart = new Event("dragstart", {
      bubbles: true,
      cancelable: true,
    });
    expect(inlineCode?.dispatchEvent(dragStart)).toBe(false);

    const mouseMove = new MouseEvent("mousemove", {
      bubbles: true,
      buttons: 1,
      cancelable: true,
      clientX: 20,
      clientY: 20,
    });
    expect(document.dispatchEvent(mouseMove)).toBe(false);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
    expect(view.state.selection.empty).toBe(false);
    expect(view.state.selection.anchor).toBe(inlineCodePosition + 3);
    expect(view.state.selection.head).toBe(inlineCodePosition + 1);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );

    const mouseUp = new MouseEvent("mouseup", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 20,
      clientY: 20,
    });
    expect(document.dispatchEvent(mouseUp)).toBe(false);

    // 拖选后浏览器仍可能补发 click，必须拦截，不能再次折叠刚建立的选区。
    const click = new MouseEvent("click", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 20,
      clientY: 20,
    });
    expect(inlineCode?.dispatchEvent(click)).toBe(false);
    expect(view.state.selection.empty).toBe(false);
  });

  it("leaves inline code editing when the selection extends outside it", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "test",
              styles: { code: true },
            },
            {
              type: "text",
              text: " tail",
              styles: {},
            },
          ],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let inlineCodePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "test") inlineCodePosition = position;
      return true;
    });
    expect(inlineCodePosition).toBeTypeOf("number");

    const codePosition = inlineCodePosition as number;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, codePosition + 1),
      ),
    );
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          codePosition + 1,
          codePosition + 5,
        ),
      ),
    );

    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);
    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );
  });

  it("keeps the editing caret when arrow navigation enters another inline code", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "222",
              styles: { code: true },
            },
            {
              type: "text",
              text: " ",
              styles: {},
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "333",
              styles: { code: true },
            },
            {
              type: "text",
              text: " ",
              styles: {},
            },
          ],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    const positions = new Map<string, number>();
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text) positions.set(node.text, position);
      return true;
    });
    const firstPosition = positions.get("222");
    const secondPosition = positions.get("333");
    expect(firstPosition).toBeTypeOf("number");
    expect(secondPosition).toBeTypeOf("number");

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (firstPosition as number) + 1),
      ),
    );
    const firstCode = container.querySelectorAll("code")[0];
    const firstCodeClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(firstCodeClick, "target", {
      configurable: true,
      value: firstCode,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, (firstPosition as number) + 1, firstCodeClick),
    );

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (secondPosition as number) + 1),
      ),
    );
    expect(
      view.posAtDOM(
        container.querySelector(".editor-inline-code__editing-caret") as Node,
        0,
      ),
    ).toBe((secondPosition as number) + 1);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (secondPosition as number) + 3),
      ),
    );
    expect(
      container.querySelector(".editor-inline-code__editing-trailing-caret"),
    ).not.toBe(null);
    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (firstPosition as number) + 1),
      ),
    );
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, firstPosition as number),
      ),
    );
    expect(
      view.posAtDOM(
        container.querySelector(".editor-inline-code__editing-caret") as Node,
        0,
      ),
    ).toBe(firstPosition);

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (firstPosition as number) + 1),
      ),
    );
    const downEvent = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowDown",
    });
    view.dom.dispatchEvent(downEvent);
    expect(downEvent.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe((secondPosition as number) + 1);
    expect(
      view.posAtDOM(
        container.querySelector(".editor-inline-code__editing-caret") as Node,
        0,
      ),
    ).toBe((secondPosition as number) + 1);

    const upEvent = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowUp",
    });
    view.dom.dispatchEvent(upEvent);
    expect(upEvent.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe((firstPosition as number) + 1);
    expect(
      view.posAtDOM(
        container.querySelector(".editor-inline-code__editing-caret") as Node,
        0,
      ),
    ).toBe((firstPosition as number) + 1);
  });

  it("leaves vertical navigation native when the adjacent block is not pure inline code", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "111",
              styles: { code: true },
            },
          ],
        },
        {
          type: "paragraph",
          content: "plain",
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let inlineCodePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "111") inlineCodePosition = position;
      return true;
    });
    expect(inlineCodePosition).toBeTypeOf("number");

    const position = (inlineCodePosition as number) + 1;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, position),
      ),
    );
    const code = container.querySelector("code");
    const codeClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(codeClick, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, position, codeClick),
    );

    const downEvent = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowDown",
    });
    view.dom.dispatchEvent(downEvent);

    expect(downEvent.defaultPrevented).toBe(false);
    expect(view.state.selection.from).toBe(position);
    expect(
      container.querySelector(".editor-inline-code__editing-caret"),
    ).not.toBe(null);
  });

  it.each(["ArrowUp", "ArrowDown"])(
    "keeps native %s movement within a wrapped inline code line",
    (key) => {
      setupMatchMedia();
      const editor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "first", styles: { code: true } }],
          },
          {
            type: "paragraph",
            content: [{ type: "text", text: "second", styles: { code: true } }],
          },
        ],
      });
      render(createElement(BlockNoteView, { editor }));
      const view = editor.prosemirrorView;
      const current = key === "ArrowDown" ? "first" : "second";
      let position: number | undefined;
      view.state.doc.descendants((node, from) => {
        if (node.isText && node.text === current) position = from + 1;
        return true;
      });
      expect(position).toBeTypeOf("number");
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, position as number),
        ),
      );
      vi.spyOn(view, "endOfTextblock").mockReturnValue(false);

      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
      });
      view.dom.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(view.state.selection.from).toBe(position);
    },
  );

  it("lands on a visible character boundary when moving between code-only blocks", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "ab😀", styles: { code: true } }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "😀z", styles: { code: true } }],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    const positions = new Map<string, number>();
    view.state.doc.descendants((node, from) => {
      if (node.isText && node.text) positions.set(node.text, from);
      return true;
    });
    const source = positions.get("ab😀");
    const target = positions.get("😀z");
    expect(source).toBeTypeOf("number");
    expect(target).toBeTypeOf("number");
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (source as number) + 1),
      ),
    );

    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowDown",
    });
    view.dom.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe((target as number) + 2);
  });

  it("moves vertically when the cursor implicitly activates inline code", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "111",
              styles: { code: true },
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "222",
              styles: { code: true },
            },
          ],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    const positions = new Map<string, number>();
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text) positions.set(node.text, position);
      return true;
    });
    const firstPosition = positions.get("111");
    const secondPosition = positions.get("222");
    expect(firstPosition).toBeTypeOf("number");
    expect(secondPosition).toBeTypeOf("number");
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (secondPosition as number) + 1),
      ),
    );

    const upEvent = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowUp",
    });
    view.dom.dispatchEvent(upEvent);

    expect(upEvent.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe((firstPosition as number) + 1);
  });

  it("keeps horizontal navigation inside list-first inline code", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "heading" },
        {
          type: "bulletListItem",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, (codePosition as number) + 1),
      ),
    );
    const code = container.querySelector("code");
    const click = new MouseEvent("click", { button: 0, bubbles: true });
    Object.defineProperty(click, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, (codePosition as number) + 1, click),
    );
    const firstLeft = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowLeft",
    });
    view.dom.dispatchEvent(firstLeft);
    expect(firstLeft.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe(codePosition);
    expect(
      view.posAtDOM(
        container.querySelector(".editor-inline-code__editing-caret") as Node,
        0,
      ),
    ).toBe(codePosition);
    const editingCaret = container.querySelector(
      ".editor-inline-code__editing-caret",
    );
    const openingMarker = container.querySelector(
      ".editor-inline-code__editing-marker--start",
    );
    expect(openingMarker?.nextElementSibling).toBe(editingCaret);
    expect(
      Array.from(
        container.querySelectorAll(".editor-inline-code__editing-marker"),
        (marker) => marker.textContent,
      ),
    ).toEqual(["`", "`"]);

    const right = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowRight",
    });
    (editingCaret as HTMLElement).dispatchEvent(right);
    expect(right.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe((codePosition as number) + 1);

    view.dom.dispatchEvent(firstLeft);
    expect(view.state.selection.from).toBe(codePosition);
    const boundaryLeft = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowLeft",
    });
    view.dom.dispatchEvent(boundaryLeft);
    expect(boundaryLeft.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe(codePosition);
    const boundaryCaret = container.querySelector(
      ".editor-inline-code__editing-caret",
    );
    const boundaryMarker = container.querySelector(
      ".editor-inline-code__editing-marker--start",
    );
    expect(boundaryMarker?.previousElementSibling).toBe(boundaryCaret);

    const exitLeft = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowLeft",
    });
    view.dom.dispatchEvent(exitLeft);
    expect(exitLeft.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe(codePosition);
    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );
  });

  it("keeps the list-first inline code editing at its trailing boundary", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [
            { type: "text", text: "code", styles: { code: true } },
            { type: "text", text: " trailing", styles: {} },
          ],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");
    const codeEnd = (codePosition as number) + 4;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, codeEnd)),
    );
    editor.focus();
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowRight",
    });
    view.dom.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe(codeEnd);
    expect(
      container.querySelector(".editor-inline-code__editing-closing-boundary"),
    ).not.toBe(null);
  });

  it("inserts plain text to the left of a list-first inline code boundary", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const boundary = codePosition as number;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, boundary))
        .setMeta("editor-inline-code-editing$", {
          activeRange: { from: boundary, to: boundary + 4 },
          openingBoundaryPosition: boundary,
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );

    const input = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      data: "2",
      inputType: "insertText",
    });
    view.dom.dispatchEvent(input);
    expect(input.defaultPrevented).toBe(true);

    expect(view.state.selection.from).toBe(boundary + 1);
    const inlineTextNodes: Array<{ text: string; isCode: boolean }> = [];
    view.state.doc.descendants((node) => {
      if (node.isText && node.text) {
        inlineTextNodes.push({
          text: node.text,
          isCode: node.marks.some((mark) => mark.type.name === "code"),
        });
      }
      return true;
    });
    expect(inlineTextNodes).toContainEqual({ text: "2", isCode: false });
    expect(inlineTextNodes).toContainEqual({ text: "code", isCode: true });
    const openingMarker = container.querySelector(
      ".editor-inline-code__editing-marker--start",
    );
    const boundaryCaret = container.querySelector(
      ".editor-inline-code__editing-caret",
    );
    expect(openingMarker?.previousElementSibling).toBe(boundaryCaret);
  });

  it("inserts text inside a list-first inline code at its content start", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, codePosition as number),
      ),
    );
    simulateTextInput(editor, "1");

    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "1code",
        styles: { code: true },
      },
    ]);
  });

  it("keeps the first code character reachable after leaving the virtual opening boundary", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const boundary = codePosition as number;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, boundary))
        .setMeta("editor-inline-code-editing$", {
          activeRange: { from: boundary, to: boundary + 4 },
          openingBoundaryPosition: boundary,
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );

    const right = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowRight",
    });
    view.dom.dispatchEvent(right);

    expect(right.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe(boundary);
    simulateTextInput(editor, "1");
    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "1code",
        styles: { code: true },
      },
    ]);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);
  });

  it("keeps code insertion active after repeated input at the virtual opening boundary", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const boundary = codePosition as number;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, boundary))
        .setMeta("editor-inline-code-editing$", {
          activeRange: { from: boundary, to: boundary + 4 },
          openingBoundaryPosition: boundary,
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );

    for (const character of "2222222") {
      const input = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        data: character,
        inputType: "insertText",
      });
      const nativeInputAllowed = view.dom.dispatchEvent(input);
      if (nativeInputAllowed) {
        view.dispatch(view.state.tr.insertText(character));
      }
      view.dom.dispatchEvent(new Event("input", { bubbles: true }));
    }
    const right = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowRight",
    });
    view.dom.dispatchEvent(right);
    expect(right.defaultPrevented).toBe(true);

    simulateTextInput(editor, "1");
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "2222222", styles: {} },
      { type: "text", text: "1code", styles: { code: true } },
    ]);
  });

  it("keeps a browser-normalized caret at the virtual opening boundary", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const boundary = codePosition as number;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, boundary + 1))
        .setMeta("editor-inline-code-editing$", {
          activeRange: { from: boundary, to: boundary + 4 },
          openingBoundaryPosition: boundary,
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );

    typeString(editor, "222");

    expect(editor.document[0].content).toEqual([
      { type: "text", text: "222", styles: {} },
      { type: "text", text: "code", styles: { code: true } },
    ]);
  });

  it("reanchors right navigation before the first code character after paste input", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [{ type: "text", text: "code", styles: { code: true } }],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const boundary = codePosition as number;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, boundary + 1))
        .setMeta("editor-inline-code-editing$", {
          activeRange: { from: boundary, to: boundary + 4 },
          openingBoundaryPosition: boundary,
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );

    const right = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowRight",
    });
    view.dom.dispatchEvent(right);
    expect(right.defaultPrevented).toBe(true);
    expect(view.state.selection.from).toBe(boundary);

    simulateTextInput(editor, "1");
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "1code", styles: { code: true } },
    ]);
  });

  it("does not keep the inline code caret after text is inserted before its boundary", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [
            { type: "text", text: "prefix", styles: {} },
            { type: "text", text: "code", styles: { code: true } },
          ],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const boundary = codePosition as number;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, boundary),
      ),
    );
    const code = container.querySelector("code");
    const click = new MouseEvent("click", { button: 0, bubbles: true });
    Object.defineProperty(click, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) => handler(view, boundary, click));
    view.dispatch(
      view.state.tr.replaceWith(
        boundary,
        boundary,
        view.state.schema.text("x"),
      ),
    );

    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);
  });

  it("clears the inline code caret when an input transaction carries plugin state", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "bulletListItem",
          content: [
            { type: "text", text: "prefix", styles: {} },
            { type: "text", text: "code", styles: { code: true } },
          ],
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    const view = editor.prosemirrorView;
    let codePosition: number | undefined;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "code") codePosition = position;
      return true;
    });
    expect(codePosition).toBeTypeOf("number");

    const boundary = codePosition as number;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, boundary))
        .setMeta("editor-inline-code-editing$", {
          activeRange: { from: boundary, to: boundary + 4 },
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );
    view.dispatch(
      view.state.tr
        .replaceWith(boundary, boundary, view.state.schema.text("x"))
        .setMeta("editor-inline-code-editing$", {
          activeRange: { from: boundary + 1, to: boundary + 5 },
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );

    expect(container.querySelector(".editor-inline-code__editing-caret")).toBe(
      null,
    );
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);
  });

  it("expands only within the inline code trailing click tolerance", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const position = inlineCodePosition + 1;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, position),
      ),
    );
    editor.focus();
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);

    const outsideClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(outsideClick, "target", {
      configurable: true,
      value: view.dom,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, position, outsideClick),
    );

    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);

    const code = container.querySelector("code");
    expect(code).not.toBe(null);
    const codeClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(codeClick, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, position, codeClick),
    );

    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);

    const trailingCode = container.querySelector("code");
    expect(trailingCode).not.toBe(null);
    vi.spyOn(
      trailingCode as HTMLElement,
      "getBoundingClientRect",
    ).mockReturnValue({
      bottom: 30,
      height: 20,
      left: 10,
      right: 80,
      top: 10,
      width: 70,
      x: 10,
      y: 10,
      toJSON: () => ({}),
    });
    const markerClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
      clientX: 95,
      clientY: 20,
    });
    Object.defineProperty(markerClick, "target", {
      configurable: true,
      value: container,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, position, markerClick),
    );

    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);

    const updatedCode = container.querySelector("code");
    expect(updatedCode).not.toBe(null);
    vi.spyOn(
      updatedCode as HTMLElement,
      "getBoundingClientRect",
    ).mockReturnValue({
      bottom: 30,
      height: 20,
      left: 10,
      right: 80,
      top: 10,
      width: 70,
      x: 10,
      y: 10,
      toJSON: () => ({}),
    });

    const farOutsideClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
      clientX: 97,
      clientY: 20,
    });
    Object.defineProperty(farOutsideClick, "target", {
      configurable: true,
      value: container,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, position, farOutsideClick),
    );

    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).toBe(null);
  });

  it("opens the virtual boundary when the visible opening marker is clicked", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const code = container.querySelector("code");
    expect(code).not.toBe(null);
    const codeClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(codeClick, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, inlineCodePosition, codeClick),
    );
    editor.focus();
    const openingMarker = container.querySelector(
      ".editor-inline-code__editing-marker--start",
    );
    expect(openingMarker).not.toBe(null);

    const click = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(click, "target", {
      configurable: true,
      value: openingMarker,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, inlineCodePosition, click),
    );
    editor.focus();

    simulateTextInput(editor, "1");
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "1test", styles: { code: true } },
    ]);
  });

  it("keeps Vditor-style markers expanded while typing at the code end", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const position = inlineCodePosition + 4;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, position),
      ),
    );
    const code = container.querySelector("code");
    expect(code).not.toBe(null);
    const codeClick = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(codeClick, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) =>
      handler(view, position, codeClick),
    );
    editor.focus();

    simulateTextInput(editor, "x");

    expect(container.querySelector("code")?.textContent).toBe("testx");
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
    expect(
      container.querySelector(".editor-inline-code__editing-trailing-caret"),
    ).not.toBe(null);
  });

  it("keeps the inline code caret after repeated native text input", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const codeEnd = inlineCodePosition + 4;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, codeEnd)),
    );
    const code = container.querySelector("code");
    expect(code).not.toBe(null);
    const click = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(click, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) => handler(view, codeEnd, click));
    editor.focus();

    for (const character of "123232333aaaf") {
      const input = new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        data: character,
        inputType: "insertText",
      });
      const nativeInputAllowed = view.dom.dispatchEvent(input);
      if (nativeInputAllowed) {
        view.dispatch(view.state.tr.insertText(character));
      }
      view.dom.dispatchEvent(new Event("input", { bubbles: true }));

      expect(
        container.querySelector(".editor-inline-code__editing-content"),
      ).not.toBe(null);
      expect(
        container.querySelector(".editor-inline-code__editing-trailing-caret"),
      ).not.toBe(null);
    }
  });

  it("keeps the inline code caret while user-event types at its end", async () => {
    const user = userEvent.setup();
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const codeEnd = inlineCodePosition + 4;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, codeEnd)),
    );
    const code = container.querySelector("code");
    expect(code).not.toBe(null);
    const click = new MouseEvent("click", {
      bubbles: true,
      button: 0,
    });
    Object.defineProperty(click, "target", {
      configurable: true,
      value: code,
    });
    view.someProp("handleClick", (handler) => handler(view, codeEnd, click));
    editor.focus();

    await user.keyboard("123232333aaaf");

    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
    expect(
      container.querySelector(".editor-inline-code__editing-trailing-caret"),
    ).not.toBe(null);
  });

  it("keeps the editing caret anchored while typing inside inline code", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const cursorPosition = inlineCodePosition + 2;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cursorPosition),
      ),
    );
    editor.focus();

    for (const character of "123232333aaaf") {
      const handled = view.someProp("handleTextInput", (handler) =>
        handler(
          view,
          view.state.selection.from,
          view.state.selection.to,
          character,
          () => view.state.tr.insertText(character),
        ),
      );
      if (!handled) {
        view.dispatch(view.state.tr.insertText(character));
      }
      expect(
        container.querySelector(".editor-inline-code__editing-content"),
      ).not.toBe(null);
    }
  });

  it("re-enters inline code editing after its transient state is lost", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const cursorPosition = inlineCodePosition + 2;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, cursorPosition))
        .setMeta("editor-inline-code-editing$", {
          activeRange: null,
          openingBoundaryPosition: null,
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );

    const handled = view.someProp("handleTextInput", (handler) =>
      handler(view, cursorPosition, cursorPosition, "2", () =>
        view.state.tr.insertText("2"),
      ),
    );

    expect(handled).toBe(true);
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "te2st", styles: { code: true } },
    ]);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
  });

  it("preserves inline code editing state after the editor loses focus", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const cursorPosition = inlineCodePosition + 2;
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, cursorPosition))
        .setMeta("editor-inline-code-editing$", {
          activeRange: {
            from: inlineCodePosition,
            to: inlineCodePosition + 4,
          },
          openingBoundaryPosition: null,
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );

    view.dom.dispatchEvent(new FocusEvent("blur"));

    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);
    const handled = view.someProp("handleTextInput", (handler) =>
      handler(view, cursorPosition, cursorPosition, "2", () =>
        view.state.tr.insertText("2"),
      ),
    );
    expect(handled).toBe(true);
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "te2st", styles: { code: true } },
    ]);

    // 输入后再次失焦再继续输入，必须重新回到正常编辑态，不能沿用一次性的失焦装饰分支。
    view.dom.dispatchEvent(new FocusEvent("blur"));
    const nextCursorPosition = view.state.selection.from;
    const handledAgain = view.someProp("handleTextInput", (handler) =>
      handler(view, nextCursorPosition, nextCursorPosition, "3", () =>
        view.state.tr.insertText("3"),
      ),
    );
    expect(handledAgain).toBe(true);
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "te23st", styles: { code: true } },
    ]);
    expect(
      container.querySelectorAll(".editor-inline-code__editing-marker"),
    ).toHaveLength(2);
  });

  it("re-enters inline code at the trailing boundary after focus is lost", () => {
    const { container, editor, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    const codeEnd = inlineCodePosition + 4;

    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, codeEnd))
        .setMeta("editor-inline-code-editing$", {
          activeRange: null,
          openingBoundaryPosition: null,
          isComposing: false,
          suppressedSelectionPosition: null,
        }),
    );
    view.dom.dispatchEvent(new FocusEvent("blur"));

    const handled = view.someProp("handleTextInput", (handler) =>
      handler(view, codeEnd, codeEnd, "2", () => view.state.tr.insertText("2")),
    );

    expect(handled).toBe(true);
    expect(editor.document[0].content).toEqual([
      { type: "text", text: "test2", styles: { code: true } },
    ]);
    expect(
      container.querySelector(".editor-inline-code__editing-content"),
    ).not.toBe(null);
  });

  it("uses the native exitable code mark behavior at the paragraph end", () => {
    const { editor } = renderInlineCodeTestEditor();

    editor.setTextCursorPosition(editor.document[0].id, "end");
    editor.focus();
    pressKey(editor, "ArrowRight");
    simulateTextInput(editor, "x");

    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "test",
        styles: {
          code: true,
        },
      },
      {
        type: "text",
        text: " x",
        styles: {},
      },
    ]);
  });

  it("deletes text inside inline code without splitting its style", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "这是引用代码块",
              styles: {
                code: true,
              },
            },
          ],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    let inlineCodePosition: number | undefined;
    editor.prosemirrorState.doc.descendants((node, position) => {
      if (!node.isText || node.text !== "这是引用代码块") return true;
      inlineCodePosition = position;
      return false;
    });
    expect(inlineCodePosition).not.toBeUndefined();

    const view = editor.prosemirrorView;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          (inlineCodePosition as number) + "这是引用".length,
        ),
      ),
    );
    pressKey(editor, "Backspace");

    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "这是引代码块",
        styles: {
          code: true,
        },
      },
    ]);
  });

  it("keeps inserted text inside inline code at the native cursor", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "test",
              styles: {
                code: true,
              },
            },
          ],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    let inlineCodePosition: number | undefined;
    editor.prosemirrorState.doc.descendants((node, position) => {
      if (!node.isText || node.text !== "test") return true;
      inlineCodePosition = position;
      return false;
    });
    expect(inlineCodePosition).not.toBeUndefined();

    const view = editor.prosemirrorView;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          (inlineCodePosition as number) + 2,
        ),
      ),
    );
    simulateTextInput(editor, "x");
    editor.setTextCursorPosition(editor.document[0].id, "end");
    const inputEvent = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      data: "y",
      inputType: "insertText",
    });
    const nativeInputAllowed = view.dom.dispatchEvent(inputEvent);
    if (nativeInputAllowed) {
      view.dispatch(view.state.tr.insertText("y"));
    }

    expect(inputEvent.defaultPrevented).toBe(true);
    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "texsty",
        styles: {
          code: true,
        },
      },
    ]);
  });

  it("keeps selected inline code in the same native rich-text DOM", () => {
    const { container, inlineCodePosition, view } =
      renderInlineCodeTestEditor();
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          inlineCodePosition,
          inlineCodePosition + 4,
        ),
      ),
    );

    expect(container.querySelector("code")?.textContent).toBe("test");
    expect(container.querySelector(".editor-inline-code")).toBe(null);
    expect(
      container.querySelector(
        ".editor-inline-code__editing-content, .editor-inline-code__closing-boundary, .editor-inline-code__outside-caret-gap",
      ),
    ).toBe(null);
  });

  it("keeps input-rule inline code active at its content end", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    typeString(editor, "`test`");
    pressKey(editor, "Backspace");

    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "tes",
        styles: {
          code: true,
        },
      },
    ]);

    pressKey(editor, "Backspace");

    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "te",
        styles: {
          code: true,
        },
      },
    ]);
  });

  it("pastes markdown bullet text as sibling bullet items instead of inline marker residue", () => {
    setupMatchMedia();
    setupClipboardEvent();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    editor.pasteMarkdown("* 1\n* 2\n* List");

    expect(getDocumentSummary(editor)).toEqual([
      { type: "bulletListItem", text: "1" },
      { type: "bulletListItem", text: "2" },
      { type: "bulletListItem", text: "List" },
    ]);
    expect(editor.document.map(getInlineText).join("")).not.toContain("*");
  });

  it("pastes plain text bullet lines as sibling bullet items instead of inline marker residue", () => {
    setupMatchMedia();
    setupClipboardEvent();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    editor.pasteText("* 1\n* 2\n* List");

    expect(getDocumentSummary(editor)).toEqual([
      { type: "bulletListItem", text: "1" },
      { type: "bulletListItem", text: "2" },
      { type: "bulletListItem", text: "List" },
    ]);
    expect(editor.document.map(getInlineText).join("")).not.toContain("*");
  });

  it("pastes markdown list items as children of a non-empty quote", () => {
    setupMatchMedia();
    setupClipboardEvent();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "quote",
          content: "这是引用",
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "end");
    editor.pasteText("* 列表1\n* 列表2");

    expect(editor.document).toHaveLength(1);
    expect(editor.document[0].type).toBe("quote");
    expect(getInlineText(editor.document[0])).toBe("这是引用");
    expect(
      editor.document[0].children.map((block) => ({
        type: block.type,
        text: getInlineText(block),
      })),
    ).toEqual([
      { type: "bulletListItem", text: "列表1" },
      { type: "bulletListItem", text: "列表2" },
    ]);
  });

  it("splits a pasted quote lead line from its following bullet list", () => {
    setupMatchMedia();
    setupClipboardEvent();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "quote",
          content: "",
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    editor.pasteText("列表\n- 列表1\n- 列表2");
    expect(editor.document).toHaveLength(1);
    expect(editor.document[0].type).toBe("quote");
    expect(getInlineText(editor.document[0])).toBe("列表");
    expect(
      editor.document[0].children.map((block) => ({
        type: block.type,
        text: getInlineText(block),
      })),
    ).toEqual([
      { type: "bulletListItem", text: "列表1" },
      { type: "bulletListItem", text: "列表2" },
    ]);
    expect(
      container.querySelectorAll('[data-content-type="quote"]'),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll('[data-content-type="bulletListItem"]'),
    ).toHaveLength(2);
  });

  it("keeps a keyboard-entered bullet list inside its quote parent", async () => {
    setupMatchMedia();
    const user = userEvent.setup();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: "",
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    editor.focus();
    await user.keyboard("> - 这是引用");

    const quoteOuter = container
      .querySelector('[data-content-type="quote"]')
      ?.closest(".bn-block-outer");
    expect(
      quoteOuter?.querySelector(
        ':scope > .bn-block > .bn-block-group [data-content-type="bulletListItem"]',
      ),
    ).not.toBeNull();

    expect(editor.document).toHaveLength(1);
    expect(editor.document[0].type).toBe("quote");
    expect(getInlineText(editor.document[0])).toBe("");
    expect(editor.document[0].children).toHaveLength(1);
    expect(editor.document[0].children[0].type).toBe("bulletListItem");
    expect(getInlineText(editor.document[0].children[0])).toBe("这是引用");
  });

  it("binds the side menu of a quote child list item to its parent quote", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "quote",
          content: "",
          children: [{ type: "bulletListItem", content: "列表" }],
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    const quote = editor.document[0];
    const child = quote.children[0];
    const sideMenu = editor.getExtension(SideMenuExtension);

    sideMenu?.store?.setState(() => ({
      block: child,
      referencePos: new DOMRect(0, 0, 0, 0),
      show: true,
    }));

    expect(sideMenu?.store?.state?.block.id).toBe(quote.id);
  });

  it("runs quote list input before the default bullet list rule", () => {
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const extension = editor.getExtension("editor-quote-list-input");

    expect(extension?.runsBefore).toContain("bullet-list-item-shortcuts");
    expect(extension?.inputRules).toHaveLength(1);
  });

  it("prevents the default bullet rule from replacing a quote block", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "quote", content: "-" }],
    });
    editor.setTextCursorPosition(editor.document[0].id, "end");
    const extension = editor.getExtension("bullet-list-item-shortcuts");
    const replacement = extension?.inputRules?.[0]?.replace({
      editor,
      match: ["- "],
      range: { from: 1, to: 3 },
    });

    expect(replacement).toBeUndefined();
  });

  it("turns bullet markers after a quote line break into child list items", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "quote",
          content: "列表",
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "end");
    pressKey(editor, "Enter");
    typeString(editor, "- 列表1");
    pressKey(editor, "Enter");
    typeString(editor, "列表2");

    expect(editor.document).toHaveLength(1);
    expect(editor.document[0].type).toBe("quote");
    expect(getInlineText(editor.document[0])).toBe("列表");
    expect(
      editor.document[0].children.map((block) => ({
        type: block.type,
        text: getInlineText(block),
      })),
    ).toEqual([
      { type: "bulletListItem", text: "列表1" },
      { type: "bulletListItem", text: "列表2" },
    ]);
  });

  it("keeps Enter-created line breaks inside quote blocks", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "quote",
          content: "这是引用",
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "end");
    pressKey(editor, "Enter");
    typeString(editor, "这是引用换行");

    expect(editor.document).toHaveLength(1);
    expect(editor.document[0].type).toBe("quote");
    expect(getInlineText(editor.document[0])).toBe("这是引用\n这是引用换行");
  });

  it("exits quote blocks after pressing Enter twice on an empty quote line", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "quote",
          content: "这是引用",
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "end");
    pressKey(editor, "Enter");
    typeString(editor, "这是引用换行");
    pressKey(editor, "Enter");
    pressKey(editor, "Enter");
    typeString(editor, "跳出引用");

    expect(editor.document).toHaveLength(2);
    expect(editor.document[0].type).toBe("quote");
    expect(getInlineText(editor.document[0])).toBe("这是引用\n这是引用换行");
    expect(editor.document[1].type).toBe("paragraph");
    expect(getInlineText(editor.document[1])).toBe("跳出引用");
  });

  it("turns an input-rule-created empty quote block into a paragraph after Backspace", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: "",
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    typeString(editor, "> ");
    expect(editor.document[0].type).toBe("quote");

    pressKey(editor, "Backspace");

    expect(editor.document).toHaveLength(1);
    expect(editor.document[0].type).toBe("paragraph");
    expect(getInlineText(editor.document[0])).toBe("");
  });

  it.each(["Backspace", "Delete"])(
    "clears every block and collapses the selection after select-all then %s",
    (key) => {
      setupMatchMedia();
      const editor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [
          { type: "codeBlock", content: "const value = 1" },
          { type: "bulletListItem", content: "A list item" },
        ],
      });
      render(createElement(BlockNoteView, { editor }));

      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          new AllSelection(editor.prosemirrorView.state.doc),
        ),
      );
      pressKey(editor, key);

      expect(getDocumentSummary(editor)).toEqual([
        { type: "paragraph", text: "" },
      ]);
      expect(editor.prosemirrorView.state.selection.empty).toBe(true);
    },
  );

  it("normalizes text selections left on a block group boundary", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "Before" },
        {
          type: "table",
          content: {
            type: "tableContent",
            rows: [
              {
                cells: ["A", "B"],
              },
            ],
          },
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));

    const view = editor.prosemirrorView;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const invalidSelection = TextSelection.create(
      view.state.doc,
      1,
      view.state.doc.content.size - 1,
    );
    expect(invalidSelection.$from.parent.inlineContent).toBe(false);

    view.dispatch(view.state.tr.setSelection(invalidSelection));

    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(view.state.selection.$from.parent.inlineContent).toBe(true);
    expect(view.state.selection.$to.parent.inlineContent).toBe(true);
    warning.mockRestore();
  });

  it("renders JavaScript code blocks with CodeMirror", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "js" },
          content: "const a = 1",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(
      () => {
        const token = container.querySelector<HTMLElement>(
          ".editor-code-block__codemirror .cm-editor",
        );

        expect(token).not.toBe(null);
        expect(
          container.querySelector(".editor-code-block__codemirror .cm-line"),
        ).not.toBe(null);
      },
      { timeout: 1000 },
    );
  });

  it("parses Python code blocks for syntax highlighting", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "py" },
          content: "def get_users():\n  return True",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(
        syntaxTree(getCodeMirrorView(container).state).toString(),
      ).toContain("FunctionDefinition");
    });
  });

  it("renders fixed-size SVG markers in the code-folding gutter", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "ts" },
          content: "function demo() {\n  return 1;\n}",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      const marker = container.querySelector<HTMLElement>(
        ".cm-foldGutter .editor-code-block__fold-marker",
      );

      expect(marker).not.toBe(null);
      expect(marker?.querySelector("svg")).not.toBe(null);
    });
  });

  it("renders CodeMirror after creating a TypeScript code block from input", async () => {
    setupMatchMedia();
    mockCursorCoordinatesAfterDetachedMeasure();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    editor.focus();
    typeString(editor, "```ts ");

    await waitFor(
      () => {
        const token = container.querySelector<HTMLElement>(
          ".editor-code-block__codemirror .cm-editor",
        );

        expect(editor.document[0].type).toBe("codeBlock");
        expect(token).not.toBe(null);
        expect(
          container.querySelector(".editor-code-block__codemirror .cm-line"),
        ).not.toBe(null);
        expect(getCodeMirrorView(container).hasFocus).toBe(true);
        expect(
          container.querySelector(
            ".editor-code-block__codemirror .cm-cursor-primary",
          ),
        ).not.toBe(null);
      },
      { timeout: 1000 },
    );
  });

  it("unfolds the visible parent in one gutter click and keeps the method folded", () => {
    const { container, view, fold } = mountCodeBlock(
      "class Notes {\n  save() {\n    return true;\n  }\n}\nnext()",
    );
    const inner = fold(2);
    fold(1);
    expect(foldedRanges(view.state).size).toBe(2);
    fireEvent.click(
      container.querySelector(
        ".cm-foldGutter .cm-gutterElement:not([style*='visibility']) [title='Unfold line']",
      )!,
    );
    const remaining = foldedRanges(view.state);
    expect(remaining.size).toBe(1);
    expect(remaining.iter().from).toBe(inner.from);
  });

  it.each(["ts", "text"])(
    "keeps the else branch and adjacent statements visible when folding %s",
    (language) => {
      const content =
        "if (ok) {\n  yes()\n} else {\n  no()\n}\nconst o = {\n  value: 1\n}; use(o)";
      const { view, fold } = mountCodeBlock(content, language);
      fold(1);
      fold(6);
      expect(view.contentDOM.textContent).toContain("} else {");
      expect(view.contentDOM.textContent).toContain("}; use(o)");
      expect(view.contentDOM.textContent).not.toContain("yes()");
      expect(view.contentDOM.textContent).not.toContain("value: 1");
      expect(view.state.doc.toString()).toBe(content);
    },
  );

  it("uses the parser to ignore regex braces when folding TypeScript", () => {
    const { view, fold } = mountCodeBlock(
      "function f() {\n  return /}/.test(text)\n}\nnext()",
    );
    expect(fold(1).to).toBe(view.state.doc.line(3).from);
  });

  it("folds a real BlockNote code block with the CodeMirror gutter", async () => {
    setupMatchMedia();
    const user = userEvent.setup();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "ts" },
          content: "function demo() {\n  return 1;\n}\nnext();",
        },
      ],
    });

    const { container, findAllByTitle } = render(
      createElement(BlockNoteView, { editor }),
    );

    await user.click((await findAllByTitle("Fold line"))[0]);

    await waitFor(() => {
      expect(
        container.querySelectorAll(
          ".editor-code-block__codemirror [aria-label='folded code']",
        ).length,
      ).toBeGreaterThan(0);
      expect(getCodeMirrorView(container).state.doc.toString()).toBe(
        "function demo() {\n  return 1;\n}\nnext();",
      );
    });
  });

  it("folds a real JSON code block with the CodeMirror gutter", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "json" },
          content:
            '{\n  "accounts": [\n    {\n      "name": "FlexTV"\n    }\n  ]\n}',
        },
      ],
    });

    const { container, findAllByTitle } = render(
      createElement(BlockNoteView, { editor }),
    );
    const foldButtons = await findAllByTitle("Fold line");

    foldButtons[0].dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      }),
    );

    await waitFor(() => {
      expect(
        container.querySelectorAll(
          ".editor-code-block__codemirror [aria-label='folded code']",
        ).length,
      ).toBeGreaterThan(0);
      expect(getCodeMirrorView(container).state.doc.toString()).toBe(
        '{\n  "accounts": [\n    {\n      "name": "FlexTV"\n    }\n  ]\n}',
      );
    });
  });

  it("selects only the real BlockNote code block content with command/control+a", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "ts" },
          content: "const value = 1;\nconsole.log(value);",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.toString()).toBe(
        "const value = 1;\nconsole.log(value);",
      );
    });

    const view = getCodeMirrorView(container);
    view.focus();
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "a",
        metaKey: true,
      }),
    );

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.selection.main.from).toBe(0);
      expect(getCodeMirrorView(container).state.selection.main.to).toBe(
        "const value = 1;\nconsole.log(value);".length,
      );
    });
  });

  it("focuses CodeMirror when clicking the code block blank shell", async () => {
    setupMatchMedia();
    const user = userEvent.setup();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "js" },
          content: "const a = 1",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.toString()).toBe(
        "const a = 1",
      );
    });

    const codePane = container.querySelector<HTMLElement>(
      ".editor-code-block__code-pane",
    );
    expect(codePane).not.toBe(null);

    getCodeMirrorView(container).contentDOM.blur();
    await user.click(codePane as HTMLElement);

    expect(getCodeMirrorView(container).hasFocus).toBe(true);
  });

  it("retains the focused CodeMirror selection when the mouse leaves", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "js" },
          content: "const a = 1",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.toString()).toBe(
        "const a = 1",
      );
    });

    const view = getCodeMirrorView(container);
    view.focus();
    view.dispatch({ selection: EditorSelection.range(10, 11) });
    expect(view.state.selection.main.empty).toBe(false);

    const codeBlock = container.querySelector<HTMLElement>(
      ".editor-code-block-shell",
    );
    expect(codeBlock).not.toBe(null);

    fireEvent.mouseLeave(codeBlock as HTMLElement);

    expect(view.hasFocus).toBe(true);
    expect(view.state.selection.main.anchor).toBe(10);
    expect(view.state.selection.main.head).toBe(11);
  });

  it("shows the cursor when clicking an empty code block", async () => {
    setupMatchMedia();
    const revealCursorCoordinates = mockCursorCoordinatesUntilLayoutIsReady();
    const user = userEvent.setup();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    editor.setTextCursorPosition(editor.document[0].id, "start");
    editor.focus();
    typeString(editor, "```js ");

    await waitFor(() => {
      expect(editor.document[0].type).toBe("codeBlock");
      expect(getCodeMirrorView(container).hasFocus).toBe(true);
      expect(container.querySelector(".cm-cursor-primary")).toBe(null);
    });

    const codePane = container.querySelector<HTMLElement>(
      ".editor-code-block__code-pane",
    );
    expect(codePane).not.toBe(null);
    codePane?.addEventListener("click", revealCursorCoordinates, {
      once: true,
    });

    await user.click(codePane as HTMLElement);

    await waitFor(() => {
      expect(getCodeMirrorView(container).hasFocus).toBe(true);
      expect(container.querySelector(".cm-cursor-primary")).not.toBe(null);
    });
  });

  it("keeps CodeMirror focused when its node selection becomes a text selection", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "js" },
          content: "",
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.length).toBe(0);
    });

    const codeMirror = getCodeMirrorView(container);
    const prosemirror = editor.prosemirrorView;
    let codeBlockPosition: number | undefined;
    prosemirror.state.doc.descendants((node, position) => {
      if (node.type.name !== "codeBlock") return true;
      codeBlockPosition = position;
      return false;
    });

    expect(codeBlockPosition).not.toBeUndefined();
    prosemirror.dispatch(
      prosemirror.state.tr.setSelection(
        NodeSelection.create(
          prosemirror.state.doc,
          codeBlockPosition as number,
        ),
      ),
    );
    expect(codeMirror.hasFocus).toBe(true);

    codeMirror.dispatch({ selection: codeMirror.state.selection });

    expect(prosemirror.state.selection).toBeInstanceOf(TextSelection);
    expect(codeMirror.hasFocus).toBe(true);
  });

  it("starts a new body click sequence after entering a nested code block", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "正文" },
        { type: "codeBlock", props: { language: "text" }, content: "code" },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));
    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.toString()).toBe("code");
    });

    const view = editor.prosemirrorView;
    const cm = getCodeMirrorView(container);
    const paragraph = view.dom.querySelector("p")!;
    const position = view.posAtDOM(paragraph, 0);
    vi.spyOn(view, "posAtCoords").mockReturnValue({
      pos: position,
      inside: position - 1,
    });
    const onTriple = vi.fn(() => true);
    view.setProps({ handleTripleClick: onTriple });
    const clickBody = () => {
      fireEvent.mouseDown(paragraph, { button: 0, clientX: 20, clientY: 5 });
      fireEvent.mouseUp(paragraph, { button: 0, clientX: 20, clientY: 5 });
    };

    clickBody();
    clickBody();
    cm.focus();
    expect(cm.hasFocus).toBe(true);
    clickBody();
    expect(onTriple).not.toHaveBeenCalled();

    // 离开代码块后，正文内真正连续的三击仍要选中整段。
    clickBody();
    clickBody();
    expect(onTriple).toHaveBeenCalledTimes(1);
  });

  it("focuses CodeMirror when clicking the code content", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "js" },
          content: "const a = 1",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.toString()).toBe(
        "const a = 1",
      );
    });

    const view = getCodeMirrorView(container);
    const content = container.querySelector<HTMLElement>(
      ".editor-code-block__codemirror .cm-content",
    );
    expect(content).not.toBe(null);

    view.contentDOM.blur();
    content?.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        button: 2,
        cancelable: true,
      }),
    );

    expect(view.hasFocus).toBe(true);
  });

  it("focuses CodeMirror when clicking the line-number gutter", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "bash" },
          content: "echo ready\necho next",
        },
      ],
    });
    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.lines).toBe(2);
    });

    const view = getCodeMirrorView(container);
    const lineNumber = container.querySelector<HTMLElement>(
      ".editor-code-block__codemirror .cm-lineNumbers .cm-gutterElement",
    );
    expect(lineNumber).not.toBe(null);

    view.contentDOM.blur();
    fireEvent.mouseDown(lineNumber as HTMLElement);

    expect(view.hasFocus).toBe(true);
  });

  it("shows a check icon after copying code from the CodeMirror node view", async () => {
    setupMatchMedia();
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "js" },
          content: "console.log('copied');",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.toString()).toBe(
        "console.log('copied');",
      );
    });

    await user.click(container.querySelector(".editor-code-block-copy")!);

    expect(writeText).toHaveBeenCalledWith("console.log('copied');");
    expect(
      container.querySelector(
        '.editor-code-block-copy path[d="M20 6 9 17l-5-5"]',
      ),
    ).not.toBe(null);
  });

  it("closes the code language picker when clicking the code area", async () => {
    setupMatchMedia();
    const user = userEvent.setup();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "js" },
          content: "const a = 1",
        },
      ],
    });

    const { container, queryByRole } = render(
      createElement(BlockNoteView, { editor }),
    );

    await user.click(
      container.querySelector(".editor-code-block-language-trigger")!,
    );
    expect(queryByRole("dialog", { name: /code language/i })).not.toBe(null);

    container
      .querySelector(".editor-code-block__codemirror .cm-content")
      ?.dispatchEvent(
        new MouseEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
        }),
      );

    expect(queryByRole("dialog", { name: /code language/i })).toBe(null);
  });

  it("removes a real empty BlockNote code block after Backspace in CodeMirror", async () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "ts" },
          content: "",
        },
      ],
    });

    const { container } = render(createElement(BlockNoteView, { editor }));

    await waitFor(() => {
      expect(getCodeMirrorView(container).state.doc.toString()).toBe("");
    });

    const view = getCodeMirrorView(container);
    view.focus();
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Backspace",
      }),
    );

    await waitFor(() => {
      expect(editor.document[0].type).not.toBe("codeBlock");
    });
  });

  it("removes a real empty BlockNote code block after Backspace reaches the outer editor", () => {
    setupMatchMedia();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "json" },
          content: "",
        },
      ],
    });
    render(createElement(BlockNoteView, { editor }));
    editor.setTextCursorPosition(editor.document[0].id, "start");

    editor.prosemirrorView.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Backspace",
      }),
    );

    expect(editor.document[0].type).not.toBe("codeBlock");
  });
});

const BlockNoteView = BaseBlockNoteView<
  typeof editorSchema.blockSchema,
  typeof editorSchema.inlineContentSchema,
  typeof editorSchema.styleSchema
>;
