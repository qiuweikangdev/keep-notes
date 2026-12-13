import type { RichEditor as CoreBlockNoteEditor } from "../lib/editor-types";
import {
  BlockNoteEditor as CoreEditorFactory,
  getNodeById,
} from "@blocknote/core";
import {
  FormattingToolbarExtension,
  SideMenuExtension,
} from "@blocknote/core/extensions";
import { BlockNoteView as BaseBlockNoteView } from "@blocknote/mantine";
import { EditorView as CodeMirrorView } from "@codemirror/view";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { AllSelection, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { createElement, StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDiffStore } from "@/store/diff.store";
import type { EditorPanelGroup } from "@/store/editor.store";
import { useEditorStore } from "@/store/editor.store";
import { editorSchema } from "../lib/blocknote-schema";
import {
  editorCache,
  editorSaveCoordinator,
  richPaneViewStateRegistry,
} from "../lib/editor-runtime";
import { configureRichTextUndoHistory } from "../lib/editor-undo-history";
import { requestEditorViewportPreservation } from "../lib/editor-viewport";
import {
  LARGE_DOCUMENT_SERIALIZATION_QUIET_PERIOD_MS,
  LARGE_DOCUMENT_CHAR_LIMIT,
} from "../lib/editor-large-document";
import { parseMarkdown } from "../lib/markdown";
import { RichPreviewCache } from "../lib/rich-preview-cache";
import {
  BlockNoteEditor,
  createRichEditorBlockDragAutoScroller,
  getMarkdownParserCacheVersion,
  createRichEditorSelectionDragGuardPlugin,
  copyMarkupSelectionAsPlainText,
  EditorFormattingToolbar,
  focusEditorAtPreviewAnchor,
  getRichEditorInlineContentFromTarget,
  handleRichEditorHeadingShortcut,
  handleRichEditorSelectAllShortcut,
  isSelectionStartingAtRichEditorTextStart,
  focusEditorOutlineBlock,
  moveCursorAfterUploadedImage,
  moveRichEditorBlocksToDocumentEnd,
  readRichEditorDraggedBlockIds,
  pasteExternalHTMLTables,
  pasteMarkupAsPlainText,
  patchTableHandlesCellSelection,
  resolveEditorTextPosition,
  resolveEditorTextPositions,
  registerRichEditorSelectionDragGuardPlugin,
  richEditorDefaultUIProps,
  resolveSerializedMarkdownChange,
  uploadEditorImageFileAsAttachment,
  selectEntireRichEditorContent,
  shouldLetCodeMirrorHandleKeyboardEvent,
  shouldMarkRichEditorPointerIntent,
  shouldPreventRichEditorGutterSelectionDrag,
  shouldRejectRichEditorGutterSelectionTransaction,
  scrollRichEditorDuringBlockDrag,
  unregisterRichEditorSelectionDragGuardPlugin,
  type RichBlockNoteRuntime,
  type RichEditorSessionController,
} from "./blocknote-editor";

type SerializeMarkdown = typeof import("../lib/markdown").serializeMarkdown;

interface TestTiptapEditor {
  dispatchTransaction: (transaction: unknown) => void;
  off: (
    event: "transaction",
    listener: (payload: { transaction: { scrolledIntoView: boolean } }) => void,
  ) => void;
  on: (
    event: "transaction",
    listener: (payload: { transaction: { scrolledIntoView: boolean } }) => void,
  ) => void;
}

function getTestTiptapEditor(editor: CoreBlockNoteEditor) {
  return Reflect.get(
    editor,
    ["_", "tiptapEditor"].join(""),
  ) as TestTiptapEditor;
}

const markdownMocks = vi.hoisted(() => ({
  actualSerializeMarkdown: null as SerializeMarkdown | null,
  serializeMarkdown: vi.fn<SerializeMarkdown>(),
}));

const editorPerformanceMocks = vi.hoisted(() => ({
  measure: vi.fn(<T>(_operation: string, callback: () => T) => callback()),
}));

vi.mock("../lib/editor-performance", () => ({
  measureEditorOperation: editorPerformanceMocks.measure,
}));

vi.mock("../lib/markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/markdown")>();
  markdownMocks.actualSerializeMarkdown = actual.serializeMarkdown;
  return {
    ...actual,
    serializeMarkdown: markdownMocks.serializeMarkdown,
  };
});

beforeEach(() => {
  useEditorStore.getState().clearFileDragTargetGroupId();
  editorPerformanceMocks.measure.mockClear();
  markdownMocks.serializeMarkdown.mockReset();
  markdownMocks.serializeMarkdown.mockImplementation((...args) =>
    markdownMocks.actualSerializeMarkdown!(...args),
  );
});

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove(
    "rich-editor-selection-drag-locked",
  );
  richPaneViewStateRegistry.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("rich list source snapshots", () => {
  it("omits a newly created terminal empty bullet and saves it once filled", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "bulletListItem", content: "first" }],
    });
    const source = "- first\n";
    const baseline = await markdownMocks.actualSerializeMarkdown!(
      editor,
      editor.document,
    );
    editor.insertBlocks(
      [{ type: "bulletListItem", content: "" }],
      editor.document[0],
      "after",
    );
    const emptySnapshot = await markdownMocks.actualSerializeMarkdown!(
      editor,
      editor.document,
    );

    expect(
      resolveSerializedMarkdownChange(
        source,
        baseline,
        emptySnapshot,
        editor.document,
      ),
    ).toBeNull();

    editor.updateBlock(editor.document[1], { content: "second" });
    const filledSnapshot = await markdownMocks.actualSerializeMarkdown!(
      editor,
      editor.document,
    );
    expect(
      resolveSerializedMarkdownChange(
        source,
        emptySnapshot,
        filledSnapshot,
        editor.document,
      ),
    ).toBe("- first\n- second\n");
  });

  it("keeps an empty terminal bullet that already exists in the source", async () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "bulletListItem", content: "first" },
        { type: "bulletListItem", content: "" },
      ],
    });
    const source = "- first\n-\n";
    const baseline = await markdownMocks.actualSerializeMarkdown!(
      editor,
      editor.document,
    );
    editor.updateBlock(editor.document[0], { content: "first edited" });
    const edited = await markdownMocks.actualSerializeMarkdown!(
      editor,
      editor.document,
    );

    expect(
      resolveSerializedMarkdownChange(
        source,
        baseline,
        edited,
        editor.document,
      ),
    ).toBe("- first edited\n-\n");
  });
});

function createRect() {
  return {
    bottom: 0,
    height: 0,
    left: 0,
    right: 0,
    top: 0,
    width: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

function* emptyRectIterator() {
  yield* [];
}

function createRectList() {
  return {
    length: 0,
    item: () => null,
    [Symbol.iterator]: emptyRectIterator,
  } as DOMRectList;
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

function setupDomMeasurements() {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => document.body,
  });
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: createRect,
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: createRectList,
  });
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    value: createRectList,
  });
}

function selectTextByContent(editor: CoreBlockNoteEditor, text: string) {
  const view = editor.prosemirrorView;
  let from: number | null = null;
  let to: number | null = null;

  view.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === text) {
      from = pos;
      to = pos + node.nodeSize;
      return false;
    }

    return true;
  });

  if (from === null || to === null) {
    throw new Error(`Could not find text: ${text}`);
  }

  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)),
  );
}

async function renderCodeToolbar() {
  setupMatchMedia();
  setupDomMeasurements();
  const path = "C:/notes/code-toolbar.md";
  const content = ["```ts", "const original = 1;", "```"].join("\n");
  setupSessionTab(path, { content });
  const session = renderRealSession(path, false, content);
  const button = await session.view.findByRole("button", {
    name: "Change code language",
  });
  const open = () => {
    fireEvent.click(button);
    return session.view.container.querySelector<HTMLInputElement>(
      ".editor-code-block-language-popover input",
    )!;
  };
  return { ...session, button, open };
}

describe("code copy button", () => {
  it.each(["missing", "denied"])(
    "reports a %s clipboard without showing success and can retry",
    async (status) => {
      const { view } = await renderCodeToolbar();
      const button = view.getByRole("button", { name: "Copy code" });
      const writeText = vi.fn().mockResolvedValue(undefined);
      if (status === "denied")
        writeText.mockRejectedValueOnce(new Error("Denied"));
      vi.stubGlobal("navigator", {
        clipboard: status === "missing" ? undefined : { writeText },
      });
      await act(async () => {
        fireEvent.click(button);
      });
      expect(button).not.toHaveAttribute("data-copied", "true");
      expect(button).toHaveAccessibleName("Copy failed");
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      await act(async () => {
        fireEvent.click(button);
      });
      expect(writeText).toHaveBeenCalledWith("const original = 1;");
      expect(button).toHaveAttribute("data-copied", "true");
    },
  );
});

describe("code language picker", () => {
  it("keeps the language menu inside a narrow pane and flips it near the bottom", async () => {
    const { button, open, view } = await renderCodeToolbar();
    const pane = button.closest<HTMLElement>(".editor-rich-scroll")!;
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(150, 100, 200, 400),
    );
    const trigger = vi
      .spyOn(button, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(220, 425, 62, 28));
    const input = open();
    const menu = view.getByRole("dialog", { name: "Code language" });
    expect(menu.style.maxWidth).toBe("184px");
    expect(menu.style.top).toBe("auto");
    expect(menu.style.maxHeight).toBe("313px");
    trigger.mockReturnValue(new DOMRect(220, 110, 62, 28));
    Object.defineProperty(menu, "offsetWidth", { value: 184 });
    fireEvent.scroll(pane);
    expect(menu.style.left).toBe("-62px");
    expect(menu.style.top).not.toBe("auto");
    expect(menu.style.maxHeight).toBe("350px");
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Escape" });
    trigger.mockClear();
    fireEvent.scroll(pane);
    expect(trigger).not.toHaveBeenCalled();
  });

  it("accepts the exact language or navigates filtered matches without moving focus", async () => {
    const { view, runtime, button, open } = await renderCodeToolbar();
    let input = open();
    fireEvent.input(input, { target: { value: "java" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(runtime.current!.editor.document[0]).toMatchObject({
      props: { language: "java" },
    });
    input = open();
    expect(button).toHaveAttribute("aria-expanded", "true");
    fireEvent.input(input, { target: { value: "script" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveFocus();
    const active = view.getByRole("option", { name: "TypeScript" });
    expect(input).toHaveAttribute("aria-activedescendant", active.id);
    expect(active.tabIndex).toBe(-1);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(button).toHaveFocus();
    expect(runtime.current!.editor.document[0]).toMatchObject({
      props: { language: "javascript" },
      content: [{ text: "const original = 1;" }],
    });
  });

  it("allows mouse selection in the filter and closes on click or focus leaving the picker", async () => {
    const { view, button, open } = await renderCodeToolbar();
    const input = open();
    expect(fireEvent.mouseDown(input)).toBe(true);
    fireEvent.input(input, { target: { value: "not-a-language" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveFocus();
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.input(input, { target: { value: "py" } });
    const option = view.getByRole("option", { name: "Python" });
    expect(fireEvent.mouseDown(option)).toBe(false);
    fireEvent.click(option);
    expect(button).toHaveTextContent("py");
    expect(button).toHaveFocus();
    open();
    const copy = view.getByRole("button", { name: "Copy code" });
    act(() => copy.focus());
    expect(copy).toHaveFocus();
    expect(view.queryByRole("dialog", { name: "Code language" })).toBeNull();
  });
});

describe("BlockNoteEditor rich text selection", () => {
  it("reads a dragged block from a structurally compatible node selection", () => {
    const editor = {
      getSelection: () => undefined,
      prosemirrorState: {
        selection: {
          node: { attrs: { id: "table-id" } },
        },
      },
    } as unknown as CoreBlockNoteEditor;

    expect(readRichEditorDraggedBlockIds(editor)).toEqual(["table-id"]);
  });

  it("lets the quote-aware controller own the block side menu", () => {
    expect(richEditorDefaultUIProps.sideMenu).toBe(false);
  });

  it("keeps a parent quote side menu visible while the pointer hovers it", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/quote-side-menu-hover.md";
    const session = renderRealSession(path, false, "> - First\n> - Second");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const editor = session.runtime.current!.editor;
    const sideMenu = editor.getExtension(SideMenuExtension)!;
    const freezeMenu = vi
      .spyOn(sideMenu, "freezeMenu")
      .mockImplementation(() => {});
    const unfreezeMenu = vi
      .spyOn(sideMenu, "unfreezeMenu")
      .mockImplementation(() => {});

    act(() => {
      sideMenu.store.setState({
        block: editor.document[0],
        referencePos: new DOMRect(),
        show: true,
      });
    });

    const menu = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        '.editor-side-menu[data-quote-has-children="true"]',
      );
      expect(element).not.toBeNull();
      return element!;
    });

    fireEvent.mouseEnter(menu);
    expect(freezeMenu).toHaveBeenCalledTimes(1);

    fireEvent.mouseLeave(menu);
    expect(unfreezeMenu).toHaveBeenCalledTimes(1);
    session.view.unmount();
  });

  it("keeps the same-line gutter from extending a text selection", () => {
    const blockContent = document.createElement("div");
    const inlineContent = document.createElement("p");
    blockContent.className = "bn-block-content";
    inlineContent.className = "bn-inline-content";
    blockContent.append(inlineContent);
    const bounds = { bottom: 16, left: 24, top: 0 };

    expect(getRichEditorInlineContentFromTarget(blockContent)).toBe(
      inlineContent,
    );
    expect(getRichEditorInlineContentFromTarget(inlineContent)).toBe(
      inlineContent,
    );
    expect(shouldPreventRichEditorGutterSelectionDrag(1, 23, 8, bounds)).toBe(
      true,
    );
    expect(shouldPreventRichEditorGutterSelectionDrag(1, 24, 8, bounds)).toBe(
      false,
    );
    expect(shouldPreventRichEditorGutterSelectionDrag(1, 23, 24, bounds)).toBe(
      false,
    );
    expect(shouldPreventRichEditorGutterSelectionDrag(0, 23, 8, bounds)).toBe(
      false,
    );
    expect(shouldPreventRichEditorGutterSelectionDrag(1, 23, 8, null)).toBe(
      false,
    );
  });

  it("scrolls the editor container while a block drag owns the wheel", () => {
    const scrollContainer = document.createElement("div");
    const event = new WheelEvent("wheel", {
      cancelable: true,
      deltaMode: 1,
      deltaX: 2,
      deltaY: 3,
    });
    const preventDefault = vi.spyOn(event, "preventDefault");

    expect(scrollRichEditorDuringBlockDrag(scrollContainer, event)).toBe(true);
    expect(scrollContainer.scrollLeft).toBe(32);
    expect(scrollContainer.scrollTop).toBe(48);
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it("keeps scrolling while a block drag stays near the bottom edge", () => {
    const scrollContainer = document.createElement("div");
    scrollContainer.scrollTop = 100;
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      bottom: 500,
      height: 400,
      left: 0,
      right: 300,
      top: 100,
      width: 300,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 0;
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      nextFrameId += 1;
      frames.set(nextFrameId, callback);
      return nextFrameId;
    });
    const cancelFrame = vi.fn((frameId: number) => {
      frames.delete(frameId);
    });
    const runNextFrame = () => {
      const entry = frames.entries().next().value;
      expect(entry).toBeDefined();
      const [frameId, callback] = entry!;
      frames.delete(frameId);
      callback(0);
    };
    const autoScroller = createRichEditorBlockDragAutoScroller(
      () => scrollContainer,
      requestFrame,
      cancelFrame,
    );

    autoScroller.update(490);
    runNextFrame();
    const firstScrollTop = scrollContainer.scrollTop;
    expect(firstScrollTop).toBeGreaterThan(100);

    runNextFrame();
    expect(scrollContainer.scrollTop).toBeGreaterThan(firstScrollTop);

    autoScroller.update(300);
    runNextFrame();
    expect(frames.size).toBe(0);

    autoScroller.update(490);
    autoScroller.stop();
    expect(cancelFrame).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
  });

  it("locks native selection after a same-line gutter drag and releases it", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/selection-drag-lock.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "First\n\nSecond");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const editor = session.runtime.current!.editor;
    const inlineContent = Array.from(
      document.querySelectorAll<HTMLElement>(".ProseMirror .bn-inline-content"),
    ).find((element) => element.textContent === "Second");
    expect(inlineContent).toBeDefined();
    vi.spyOn(inlineContent!, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      bottom: 30,
      height: 20,
      left: 100,
      right: 150,
      top: 10,
      width: 50,
      x: 100,
      y: 10,
    });
    const position = editor.prosemirrorView.state.selection.from;
    const posAtCoords = vi
      .spyOn(editor.prosemirrorView, "posAtCoords")
      .mockReturnValue({ inside: position, pos: position });

    const pointerDown = new Event("pointerdown", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperties(pointerDown, {
      button: { value: 0 },
      buttons: { value: 1 },
      clientX: { value: 140 },
      clientY: { value: 20 },
    });
    fireEvent(inlineContent!, pointerDown);
    expect(posAtCoords).toHaveBeenCalledWith({ left: 140, top: 20 });
    fireEvent.mouseMove(document, {
      buttons: 1,
      clientX: 80,
      clientY: 20,
    });

    expect(
      document.documentElement.classList.contains(
        "rich-editor-selection-drag-locked",
      ),
    ).toBe(true);
    expect(posAtCoords).toHaveBeenLastCalledWith({ left: 101, top: 20 });

    fireEvent.mouseMove(document, {
      buttons: 1,
      clientX: 120,
      clientY: 40,
    });
    expect(posAtCoords).toHaveBeenLastCalledWith({ left: 120, top: 40 });

    fireEvent.mouseUp(document, { button: 0, buttons: 0 });
    expect(
      document.documentElement.classList.contains(
        "rich-editor-selection-drag-locked",
      ),
    ).toBe(false);
    session.view.unmount();
  });

  it("rejects an accidental document-prefix selection before it renders", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "First line" },
        { type: "paragraph", content: "Second line" },
        { type: "paragraph", content: "Trailing line" },
      ],
    });
    const view = editor.prosemirrorView;
    const partialSelection = TextSelection.near(view.state.doc.resolve(2));
    view.dispatch(view.state.tr.setSelection(partialSelection));

    const plugin = createRichEditorSelectionDragGuardPlugin(() => ({
      bounds: { bottom: 16, left: 24, top: 0 },
      pointer: { buttons: 1, clientX: 23, clientY: 8 },
    }));
    registerRichEditorSelectionDragGuardPlugin(editor, plugin);
    let firstTextPosition = -1;
    view.state.doc.descendants((node, position) => {
      if (firstTextPosition < 0 && node.isText && node.text === "First line") {
        firstTextPosition = position;
      }
    });
    expect(firstTextPosition).toBeGreaterThanOrEqual(0);
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(
          view.state.doc,
          firstTextPosition,
          firstTextPosition + "First line".length,
        ),
      ),
    );

    expect(view.state.selection.eq(partialSelection)).toBe(true);

    unregisterRichEditorSelectionDragGuardPlugin(editor, plugin);
    expect(
      editor.prosemirrorView.state.plugins.some(
        (item) => item.key === plugin.key,
      ),
    ).toBe(false);
  });

  it("selects the entire ProseMirror document", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "First line" },
        { type: "paragraph", content: "Second line" },
      ],
    });

    expect(selectEntireRichEditorContent(editor)).toBe(true);

    const { doc, selection } = editor.prosemirrorView.state;
    expect(selection.from).toBe(0);
    expect(selection.to).toBe(doc.content.size);
    expect(isSelectionStartingAtRichEditorTextStart(selection, doc)).toBe(true);
    expect(
      shouldRejectRichEditorGutterSelectionTransaction(
        editor.prosemirrorView.state.tr.setSelection(
          new AllSelection(editor.prosemirrorView.state.doc),
        ),
        { buttons: 1, clientX: 23, clientY: 8 },
        { bottom: 16, left: 24, top: 0 },
      ),
    ).toBe(true);
    expect(
      shouldRejectRichEditorGutterSelectionTransaction(
        editor.prosemirrorView.state.tr.setSelection(
          new AllSelection(editor.prosemirrorView.state.doc),
        ),
        { buttons: 1, clientX: 24, clientY: 8 },
        { bottom: 16, left: 24, top: 0 },
      ),
    ).toBe(false);

    const partialSelection = TextSelection.near(doc.resolve(2));
    expect(
      isSelectionStartingAtRichEditorTextStart(partialSelection, doc),
    ).toBe(false);
    expect(
      shouldRejectRichEditorGutterSelectionTransaction(
        editor.prosemirrorView.state.tr.setSelection(partialSelection),
        { buttons: 1, clientX: 23, clientY: 8 },
        { bottom: 16, left: 24, top: 0 },
      ),
    ).toBe(false);
  });

  it("handles command/control+a as full rich editor selection", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "First line" },
        { type: "paragraph", content: "Second line" },
      ],
    });
    const event = {
      altKey: false,
      ctrlKey: false,
      key: "a",
      metaKey: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      target: document.createElement("div"),
    };

    expect(handleRichEditorSelectAllShortcut(event, editor)).toBe(true);

    const { doc, selection } = editor.prosemirrorView.state;
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(selection.from).toBe(0);
    expect(selection.to).toBe(doc.content.size);
  });

  it("keeps editor shortcuts inside the code language search input", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/code-language-search.md";
    const content = ["```ts", "const original = 1;", "```"].join("\n");
    setupSessionTab(path, { content });
    const session = renderRealSession(path, false, content);
    try {
      const button = await session.view.findByRole("button", {
        name: "Change code language",
      });
      fireEvent.click(button);
      const input = session.view.container.querySelector<HTMLInputElement>(
        ".editor-code-block-language-popover input",
      )!;
      fireEvent.input(input, { target: { value: "py" } });
      expect(document.activeElement).toBe(input);
      for (const key of ["a", "2"]) {
        expect(fireEvent.keyDown(input, { key, metaKey: true })).toBe(true);
        expect(document.activeElement).toBe(input);
      }
      fireEvent.keyDown(input, { key: "Escape", isComposing: true });
      expect(input).toHaveFocus();
      fireEvent.keyDown(input, { key: "Escape" });
      expect(input).not.toBeInTheDocument();
      expect(button).toHaveFocus();
      expect(session.runtime.current!.editor.document[0]).toMatchObject({
        type: "codeBlock",
        content: [{ text: "const original = 1;" }],
      });
    } finally {
      session.view.unmount();
    }
  });

  it("lets CodeMirror handle command/control+a inside code blocks", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "First line" },
        { type: "paragraph", content: "Second line" },
      ],
    });
    const codeMirror = document.createElement("div");
    codeMirror!.className = "editor-code-block__codemirror";
    const content = document.createElement("div");
    content.className = "cm-content";
    codeMirror!.append(content);
    const event = {
      altKey: false,
      ctrlKey: false,
      key: "a",
      metaKey: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      target: content,
    };

    expect(shouldLetCodeMirrorHandleKeyboardEvent(content)).toBe(true);
    expect(handleRichEditorSelectAllShortcut(event, editor)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });
});

describe("focusEditorAtPreviewAnchor", () => {
  it("focuses an empty preview activation without scrolling the previous selection", () => {
    const editorFocus = vi.fn();
    const domFocus = vi.fn();
    const editor = {
      focus: editorFocus,
      prosemirrorView: { dom: { focus: domFocus } },
    } as unknown as CoreBlockNoteEditor;

    focusEditorAtPreviewAnchor(editor, null);

    expect(editorFocus).not.toHaveBeenCalled();
    expect(domFocus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("stops walking before trailing blocks after resolving an early target", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: Array.from({ length: 200 }, (_, index) => ({
        type: "paragraph" as const,
        content: `Block ${index}`,
      })),
    });
    const targetBlockId = editor.document[0].id;
    const blockGroup = editor.prosemirrorView.state.doc.child(0);
    const trailingBlock = blockGroup.child(blockGroup.childCount - 1);
    const trailingAttrs = trailingBlock.attrs;
    let trailingAttrsReadCount = 0;
    Object.defineProperty(trailingBlock, "attrs", {
      configurable: true,
      get: () => {
        trailingAttrsReadCount += 1;
        return trailingAttrs;
      },
    });

    expect(resolveEditorTextPosition(editor, targetBlockId, 2)).not.toBeNull();

    expect(trailingAttrsReadCount).toBe(0);
  });

  it("resolves both selection endpoints in one bounded document pass", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: Array.from({ length: 200 }, (_, index) => ({
        type: "paragraph" as const,
        content: `Block ${index}`,
      })),
    });
    const [firstBlockId, secondBlockId] = editor.document.map(
      (block) => block.id,
    );
    const blockGroup = editor.prosemirrorView.state.doc.child(0);
    const firstBlock = blockGroup.child(0);
    const firstAttrs = firstBlock.attrs;
    const trailingBlock = blockGroup.child(blockGroup.childCount - 1);
    const trailingAttrs = trailingBlock.attrs;
    let firstAttrsReadCount = 0;
    let trailingAttrsReadCount = 0;
    Object.defineProperty(firstBlock, "attrs", {
      configurable: true,
      get: () => {
        firstAttrsReadCount += 1;
        return firstAttrs;
      },
    });
    Object.defineProperty(trailingBlock, "attrs", {
      configurable: true,
      get: () => {
        trailingAttrsReadCount += 1;
        return trailingAttrs;
      },
    });

    const positions = resolveEditorTextPositions(editor, [
      { blockId: firstBlockId, textOffset: 2 },
      { blockId: secondBlockId, textOffset: 3 },
    ]);

    expect(positions.every((position) => position !== null)).toBe(true);
    expect(firstAttrsReadCount).toBe(1);
    expect(trailingAttrsReadCount).toBe(0);
  });

  it("keeps globally correct positions for nested block containers", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: "Parent",
          children: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Nested ", styles: {} },
                { type: "text", text: "target", styles: { italic: true } },
              ],
            },
          ],
        },
      ],
    });
    const nestedBlock = editor.document[0].children[0];
    const position = resolveEditorTextPosition(editor, nestedBlock.id, 9);

    expect(position).not.toBeNull();
    const resolved = editor.prosemirrorView.state.doc.resolve(position!);
    expect(resolved.parent.textContent).toBe("Nested target");
    expect(resolved.parentOffset).toBe(9);
  });

  it("maps exact nested rich-text offsets and clamps them to block content", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hello ", styles: {} },
            { type: "text", text: "world", styles: { bold: true } },
          ],
        },
      ],
    });
    const blockId = editor.document[0].id;
    const fallback = vi.spyOn(editor, "setTextCursorPosition");

    expect(resolveEditorTextPosition(editor, blockId, 9)).toBe(12);
    focusEditorAtPreviewAnchor(editor, { blockId, textOffset: 9 });
    expect(fallback).not.toHaveBeenCalled();
    expect(
      editor.prosemirrorView.state.selection.$from.parent.textContent,
    ).toBe("Hello world");
    expect(editor.prosemirrorView.state.selection.$from.parentOffset).toBe(9);

    focusEditorAtPreviewAnchor(editor, { blockId, textOffset: -20 });
    expect(editor.prosemirrorView.state.selection.$from.parentOffset).toBe(0);
    focusEditorAtPreviewAnchor(editor, { blockId, textOffset: 999 });
    expect(editor.prosemirrorView.state.selection.$from.parentOffset).toBe(11);
  });

  it("maps empty inline blocks and normalizes non-finite offsets", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "paragraph", content: "" },
        { type: "paragraph", content: "Finite" },
      ],
    });
    const [emptyBlock, textBlock] = editor.document;
    const emptyPosition = resolveEditorTextPosition(editor, emptyBlock.id, 12);
    const zeroPosition = resolveEditorTextPosition(editor, textBlock.id, 0);

    expect(emptyPosition).not.toBeNull();
    expect(
      editor.prosemirrorView.state.doc.resolve(emptyPosition!).parent
        .inlineContent,
    ).toBe(true);
    expect(resolveEditorTextPosition(editor, textBlock.id, Number.NaN)).toBe(
      zeroPosition,
    );
    expect(
      resolveEditorTextPosition(editor, textBlock.id, Number.POSITIVE_INFINITY),
    ).toBe(zeroPosition);
    expect(
      resolveEditorTextPosition(editor, textBlock.id, Number.NEGATIVE_INFINITY),
    ).toBe(zeroPosition);
  });

  it("places the exact selection without requesting browser scrolling", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "Scroll target" }],
    });
    const blockId = editor.document[0].id;
    let dispatchedTransaction: { scrolledIntoView: boolean } | null = null;
    const tiptapEditor = getTestTiptapEditor(editor);
    const readTransaction = (payload: {
      transaction: { scrolledIntoView: boolean };
    }) => {
      dispatchedTransaction = payload.transaction;
    };
    tiptapEditor.on("transaction", readTransaction);

    focusEditorAtPreviewAnchor(editor, {
      blockId,
      textOffset: 6,
    });

    expect(
      (dispatchedTransaction as { scrolledIntoView: boolean } | null)
        ?.scrolledIntoView,
    ).toBe(false);
    expect(editor.prosemirrorView.state.selection.$from.parentOffset).toBe(6);
    tiptapEditor.off("transaction", readTransaction);
  });

  it("falls back safely when the block ID is missing", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "Known" }],
    });
    const fallback = vi.spyOn(editor, "setTextCursorPosition");

    expect(() =>
      focusEditorAtPreviewAnchor(editor, {
        blockId: "missing-block",
        textOffset: 4,
      }),
    ).not.toThrow();
    expect(fallback).not.toHaveBeenCalled();
  });

  it.each(["resolve", "dispatch"] as const)(
    "falls back safely when ProseMirror %s fails",
    (failure) => {
      const editor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [{ type: "paragraph", content: "Fallback" }],
      });
      const blockId = editor.document[0].id;
      const view = editor.prosemirrorView;
      if (failure === "resolve") {
        vi.spyOn(view.state.doc, "resolve").mockImplementationOnce(() => {
          throw new Error("selection failed");
        });
      } else {
        vi.spyOn(
          getTestTiptapEditor(editor),
          "dispatchTransaction",
        ).mockImplementationOnce(() => {
          throw new Error("dispatch failed");
        });
      }
      const fallback = vi.spyOn(editor, "setTextCursorPosition");

      expect(() =>
        focusEditorAtPreviewAnchor(editor, {
          blockId,
          textOffset: 4,
        }),
      ).not.toThrow();
      expect(fallback).not.toHaveBeenCalled();
    },
  );

  it("falls back to the BlockNote cursor API for a non-text image block", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "image",
          props: { url: "https://example.com/image.png" },
        },
      ],
    });
    const blockId = editor.document[0].id;
    const setTextCursorPosition = vi.spyOn(editor, "setTextCursorPosition");

    focusEditorAtPreviewAnchor(editor, { blockId, textOffset: 42 });

    expect(setTextCursorPosition).not.toHaveBeenCalled();
  });
});

describe("BlockNoteEditor heading shortcuts", () => {
  it("handles command/control+number as heading level shortcut", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "Heading text" }],
    });
    editor.setTextCursorPosition(editor.document[0].id, "end");
    const event = {
      altKey: false,
      ctrlKey: true,
      key: "2",
      metaKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };

    expect(handleRichEditorHeadingShortcut(event, editor)).toBe(true);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(editor.document[0].type).toBe("heading");
    expect(
      editor.document[0].type === "heading"
        ? editor.document[0].props.level
        : undefined,
    ).toBe(2);
  });
});

describe("BlockNoteEditor formatting toolbar", () => {
  it("shows an inline code action in the floating formatting toolbar", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "测试" }],
    });

    const { container } = render(
      createElement(
        BlockNoteView,
        {
          editor,
          formattingToolbar: false,
        },
        createElement(EditorFormattingToolbar),
      ),
    );

    editor.setTextCursorPosition(editor.document[0].id, "start");

    act(() => {
      editor.getExtension(FormattingToolbarExtension)?.store.setState(true);
    });

    await waitFor(() => {
      expect(
        container.querySelector(
          'button[aria-label="Inline code (persists in markdown)"]',
        ),
      ).not.toBe(null);
    });
  });

  it("turns selected markdown inline code markers into a code style", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "`test`" }],
    });

    const { container } = render(
      createElement(
        BlockNoteView,
        {
          editor,
          formattingToolbar: false,
        },
        createElement(EditorFormattingToolbar),
      ),
    );

    selectTextByContent(editor, "`test`");

    act(() => {
      editor.getExtension(FormattingToolbarExtension)?.store.setState(true);
    });

    const button = await waitFor(() => {
      const action = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Inline code (persists in markdown)"]',
      );
      expect(action).not.toBe(null);
      return action!;
    });

    fireEvent.click(button);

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
});

describe("BlockNoteEditor outline navigation focus", () => {
  it("moves the outline cursor without requesting an unmanaged selection scroll", () => {
    const calls: string[] = [];
    const editor = {
      getBlock: vi.fn(() => ({ id: "heading-1", type: "heading" })),
      focus: vi.fn(() => calls.push("focus")),
      setTextCursorPosition: vi.fn(() => calls.push("set-cursor")),
    };

    expect(focusEditorOutlineBlock(editor, "heading-1")).toBe(true);

    expect(calls).toEqual(["set-cursor"]);
    expect(editor.focus).not.toHaveBeenCalled();
    expect(editor.setTextCursorPosition).toHaveBeenCalledWith(
      "heading-1",
      "start",
    );
  });

  it("does not fall back to a scrolling cursor API when ProseMirror fails", () => {
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "heading", props: { level: 1 }, content: "Heading" },
      ],
    });
    const blockId = editor.document[0].id;
    vi.spyOn(
      getTestTiptapEditor(editor),
      "dispatchTransaction",
    ).mockImplementationOnce(() => {
      throw new Error("dispatch failed");
    });
    const fallback = vi.spyOn(editor, "setTextCursorPosition");

    expect(focusEditorOutlineBlock(editor, blockId)).toBe(false);
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe("BlockNoteEditor pasted image selection", () => {
  it("moves the cursor to the following text block after an uploaded image", () => {
    const editor = {
      document: [
        { id: "image-1", type: "image" },
        { id: "paragraph-1", type: "paragraph" },
      ],
      getBlock: vi.fn((id: string) =>
        id === "image-1" ? { id: "image-1", type: "image" } : undefined,
      ),
      insertBlocks: vi.fn(),
      setTextCursorPosition: vi.fn(),
    };

    expect(moveCursorAfterUploadedImage(editor, "image-1")).toBe(true);

    expect(editor.insertBlocks).not.toHaveBeenCalled();
    expect(editor.setTextCursorPosition).toHaveBeenCalledWith(
      "paragraph-1",
      "start",
    );
  });

  it("creates a following text block when the uploaded image is last", () => {
    const insertedBlock = { id: "paragraph-2", type: "paragraph" };
    const editor = {
      document: [{ id: "image-1", type: "image" }],
      getBlock: vi.fn((id: string) =>
        id === "image-1" ? { id: "image-1", type: "image" } : undefined,
      ),
      insertBlocks: vi.fn(() => [insertedBlock]),
      setTextCursorPosition: vi.fn(),
    };

    expect(moveCursorAfterUploadedImage(editor, "image-1")).toBe(true);

    expect(editor.insertBlocks).toHaveBeenCalledWith(
      [{ type: "paragraph", content: "" }],
      "image-1",
      "after",
    );
    expect(editor.setTextCursorPosition).toHaveBeenCalledWith(
      "paragraph-2",
      "start",
    );
  });

  it("does not move the cursor for non-image upload blocks", () => {
    const editor = {
      document: [{ id: "paragraph-1", type: "paragraph" }],
      getBlock: vi.fn(() => ({ id: "paragraph-1", type: "paragraph" })),
      insertBlocks: vi.fn(),
      setTextCursorPosition: vi.fn(),
    };

    expect(moveCursorAfterUploadedImage(editor, "paragraph-1")).toBe(false);

    expect(editor.insertBlocks).not.toHaveBeenCalled();
    expect(editor.setTextCursorPosition).not.toHaveBeenCalled();
  });
});

describe("BlockNoteEditor pasted image upload", () => {
  it("uses the latest workspace path when saving pasted images", async () => {
    let workspaceRootPath: string | null = null;
    const saveImageAttachment = vi.fn(async () => ({
      code: 1,
      data: {
        filePath: "/workspace/notes/attachments/1782999636770-image.png",
        url: "attachments/1782999636770-image.png",
      },
    }));
    const file = new File([Uint8Array.from([1, 2, 3])], "image.png", {
      type: "image/png",
    });

    workspaceRootPath = "/workspace/notes";
    const url = await uploadEditorImageFileAsAttachment(file, {
      getWorkspaceRootPath: () => workspaceRootPath,
      getMarkdownFilePath: () => "/workspace/notes/daily.md",
      saveImageAttachment,
      moveCursorAfterUpload: vi.fn(),
    });

    expect(url).toBe("attachments/1782999636770-image.png");
    expect(saveImageAttachment).toHaveBeenCalledWith({
      workspaceRootPath: "/workspace/notes",
      markdownFilePath: "/workspace/notes/daily.md",
      fileName: "image.png",
      mimeType: "image/png",
      data: Uint8Array.from([1, 2, 3]).buffer,
    });
  });
});

describe("BlockNoteEditor user intent tracking", () => {
  it("ignores pointer events from code block display controls", () => {
    const shell = document.createElement("div");
    shell.className = "editor-code-block-shell";
    const gutter = document.createElement("div");
    gutter.className = "cm-gutters";
    const foldButton = document.createElement("button");
    foldButton.className = "cm-foldGutter";
    gutter.append(foldButton);
    shell.append(gutter);

    expect(shouldMarkRichEditorPointerIntent(foldButton)).toBe(false);
    expect(shouldMarkRichEditorPointerIntent(gutter)).toBe(false);
  });

  it("keeps pointer intent tracking for code block toolbar actions", () => {
    const toolbar = document.createElement("div");
    toolbar.className = "editor-code-block__toolbar";
    const languageButton = document.createElement("button");
    languageButton.className = "editor-code-block-language-trigger";
    toolbar.append(languageButton);

    expect(shouldMarkRichEditorPointerIntent(languageButton)).toBe(true);
  });

  it("keeps pointer intent tracking for editable code content", () => {
    const shell = document.createElement("div");
    shell.className = "editor-code-block-shell";
    const code = document.createElement("code");
    code.className = "editor-code-block__content";
    shell.append(code);

    expect(shouldMarkRichEditorPointerIntent(code)).toBe(true);
  });
});

describe("BlockNoteEditor external paste Markdown", () => {
  it.each([
    { content: "", structured: false },
    { content: "Before", structured: false },
    { content: "", structured: true },
    { content: "Before", structured: true },
  ])(
    "normalizes external presentation styles to Markdown (%j)",
    async ({ content, structured }) => {
      setupMatchMedia();
      setupDomMeasurements();
      vi.stubGlobal("ClipboardEvent", Event);
      const path = `C:/notes/external-styled-paste-${content || "empty"}-${structured ? "mixed" : "inline"}.md`;
      setupSessionTab(path, { content });
      const session = renderRealSession(path, false, content);

      try {
        await waitFor(() => expect(session.runtime.current).not.toBeNull());
        const editor = session.runtime.current!.editor;
        editor.setTextCursorPosition(editor.document[0], "end");
        const html = [
          '<h2 style="color: rgb(50, 60, 70); text-align: center">Title</h2>',
          '<p style="background-color: rgb(240, 240, 240)">',
          "<u><strong>Bold</strong></u> and <em>italic</em> ",
          '<a href="https://example.com" style="color: blue">link</a></p>',
          '<p><u style="font-weight: bold; color: red">CSS bold</u> <span style="text-decoration: underline line-through">deleted</span></p>',
          '<ul><li style="color: red">Item</li></ul>',
          structured
            ? '<table><tr><th>Column</th></tr><tr><td><u><span style="color: red">Cell</span></u></td></tr></table><pre><code class="language-js">const value = 1;</code></pre>'
            : "",
        ].join("");
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", {
          value: {
            getData: (type: string) =>
              type === "text/html" ? html : "Title\nBold and italic link\nItem",
            types: ["text/html", "text/plain"],
          },
        });

        act(() => {
          editor.prosemirrorView.dom.dispatchEvent(event);
        });

        const saved = await markdownMocks.actualSerializeMarkdown!(
          editor,
          editor.document,
        );
        expect(saved).not.toContain("keep-notes:rich-block");
        expect(saved).toContain(
          content && !structured ? "BeforeTitle" : "## Title",
        );
        expect(saved).toContain("**Bold**");
        expect(saved.match(/\*\*Bold\*\*/gu)).toHaveLength(1);
        expect(saved).toContain("*italic*");
        expect(saved).toContain("**CSS bold**");
        expect(saved).toContain("~~deleted~~");
        expect(saved).toContain("[link](https://example.com)");
        expect(saved).toContain("Item");
        if (content) expect(saved).toContain(content);
        if (structured) {
          expect(saved).toMatch(/\| Column\s+\|/u);
          expect(saved).toContain("| Cell");
          expect(saved).toContain("```javascript\nconst value = 1;\n```");
        }
      } finally {
        session.view.unmount();
      }
    },
  );

  it("retains presentation styles copied through the internal clipboard", () => {
    setupMatchMedia();
    setupDomMeasurements();
    const sourceEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "paragraph",
          props: { textAlignment: "center" },
          content: [
            {
              type: "text",
              text: "Styled",
              styles: { underline: true, textColor: "red" },
            },
          ],
        },
      ],
    });
    const editor = CoreEditorFactory.create({ schema: editorSchema });
    const view = render(createElement(BlockNoteView, { editor }));
    try {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "blocknote/html"
              ? sourceEditor.blocksToFullHTML(sourceEditor.document)
              : type === "text/html"
                ? sourceEditor.blocksToHTMLLossy(sourceEditor.document)
                : "Styled",
          types: ["blocknote/html", "text/html", "text/plain"],
        },
      });
      expect(pasteExternalHTMLTables(editor, event as ClipboardEvent)).toBe(
        true,
      );
      expect(editor.document[0].props).toMatchObject({
        textAlignment: "center",
      });
      expect(editor.document[0].content).toEqual(
        sourceEditor.document[0].content,
      );
    } finally {
      view.unmount();
    }
  });

  it.each([
    ["text/plain", "Text\n"],
    ["text/html", "<p>Text<br></p>"],
    ["text/html", "<p><strong>Text<br></strong></p>"],
    ["text/html", "<p>First<br>Text<br></p>"],
    ["text/html", "<p>Text<br> </p>"],
    ["text/html", "<h2>Text<br></h2>"],
    ["text/html", "<ul><li>Text<br></li></ul>"],
    ["text/html", '<p><a href="https://example.com">Text<br></a></p>'],
  ])(
    "does not leave a terminal backslash after pasting %s %j",
    async (mime, source) => {
      setupMatchMedia();
      setupDomMeasurements();
      vi.stubGlobal("ClipboardEvent", Event);
      const path = `C:/notes/external-terminal-break-${encodeURIComponent(source)}.md`;
      setupSessionTab(path, { content: "" });
      const session = renderRealSession(path, false, "");

      try {
        await waitFor(() => expect(session.runtime.current).not.toBeNull());
        const editor = session.runtime.current!.editor;
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", {
          value: {
            getData: (type: string) => (type === mime ? source : "Text\n"),
            types: [mime],
          },
        });
        act(() => {
          editor.prosemirrorView.dom.dispatchEvent(event);
        });
        const saved = await markdownMocks.actualSerializeMarkdown!(
          editor,
          editor.document,
        );
        expect(saved.trimEnd()).not.toMatch(/\\(?:\*\*)?$/u);
        expect(saved).toContain("Text");
        const reopened = await parseMarkdown(editor, saved);
        expect(JSON.stringify(reopened)).not.toContain("Text\\\\");
        if (source.includes("First")) {
          expect(saved).toContain("First\\\nText");
        }
      } finally {
        session.view.unmount();
      }
    },
  );
});

describe("BlockNoteEditor code paste", () => {
  it.each(["text/plain", "text/markdown"])(
    "pastes a fenced Go code block copied as %s from Markdown source",
    async (mimeType) => {
      setupMatchMedia();
      setupDomMeasurements();
      vi.stubGlobal("ClipboardEvent", Event);
      const path = `C:/notes/markdown-go-code-paste-${mimeType.replace("/", "-")}.md`;
      const code = [
        "// 语法",
        "var 变量名 类型",
        "",
        "// 声明",
        "var age int = 18",
        "",
        "// 多变量声明",
        "var a, b int",
      ].join("\n");
      const source = `\`\`\`go\n${code}\n\`\`\``;
      setupSessionTab(path);
      const session = renderRealSession(path, false, "");

      try {
        await waitFor(() => expect(session.runtime.current).not.toBeNull());
        const editor = session.runtime.current!.editor;
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", {
          value: {
            getData: (type: string) => (type === mimeType ? source : ""),
            types: [mimeType],
          },
        });

        act(() => {
          editor.prosemirrorView.dom.dispatchEvent(event);
        });

        await waitFor(() => {
          expect(editor.document).toMatchObject([
            {
              type: "codeBlock",
              props: { language: "go" },
              content: [{ type: "text", text: code, styles: {} }],
            },
          ]);
        });
        expect(
          await markdownMocks.actualSerializeMarkdown!(editor, editor.document),
        ).toBe(`${source}\n`);
        act(() => {
          expect(editor.undo()).toBe(true);
        });
        expect(editor.document).toMatchObject([
          { type: "paragraph", content: [] },
        ]);
        act(() => {
          expect(editor.redo()).toBe(true);
        });
        expect(editor.document[0]).toMatchObject({
          type: "codeBlock",
          props: { language: "go" },
          content: [{ text: code }],
        });
      } finally {
        session.view.unmount();
      }
    },
  );

  it("pastes Markdown code between paragraph text without losing either side", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/markdown-code-middle-paste.md";
    const source = "```go\nvar age int = 18\n```";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "BeforeAfter");

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const position = resolveEditorTextPosition(
        editor,
        editor.document[0].id,
        "Before".length,
      );
      expect(position).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(editor.prosemirrorView.state.doc, position!),
        ),
      );
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? source : ""),
          types: ["text/plain"],
        },
      });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document).toMatchObject([
        { type: "paragraph", content: [{ text: "Before" }] },
        {
          type: "codeBlock",
          props: { language: "go" },
          content: [{ text: "var age int = 18" }],
        },
        { type: "paragraph", content: [{ text: "After" }] },
      ]);
      act(() => {
        expect(editor.undo()).toBe(true);
      });
      expect(editor.document).toMatchObject([
        { type: "paragraph", content: [{ text: "BeforeAfter" }] },
      ]);
    } finally {
      session.view.unmount();
    }
  });

  it("pastes a standalone external HTML code block as a code block", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/external-html-code-block-paste.md";
    const source = "const value = 1;\nconsole.log(value);";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? `<pre><code class="language-typescript">${source}</code></pre>`
              : type === "text/plain"
                ? source
                : "",
          types: ["text/html", "text/plain"],
        },
      });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      await waitFor(() => {
        expect(editor.document[0]?.type).toBe("codeBlock");
      });
      expect(editor.document[0]).toMatchObject({
        type: "codeBlock",
        props: { language: "typescript" },
        content: [{ type: "text", text: source, styles: {} }],
      });
    } finally {
      session.view.unmount();
    }
  });

  it("keeps a single code block as a sibling when pasting into an existing paragraph", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const source = "const value = 1;\nconsole.log(value);";
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "BeforeAfter" }],
    });
    const view = render(createElement(BlockNoteView, { editor }));
    configureRichTextUndoHistory(editor);

    try {
      let textPosition: number | null = null;
      editor.prosemirrorView.state.doc.descendants((node, position) => {
        if (node.isText && node.text === "BeforeAfter") {
          textPosition = position;
          return false;
        }
        return textPosition === null;
      });
      expect(textPosition).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            textPosition! + "Before".length,
          ),
        ),
      );

      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? `<pre><code data-language="typescript">${source}</code></pre>`
              : source,
          types: ["text/html", "text/plain"],
        },
      });

      expect(pasteExternalHTMLTables(editor, event as ClipboardEvent)).toBe(
        true,
      );
      expect(editor.document.map((block) => block.type)).toEqual([
        "paragraph",
        "codeBlock",
        "paragraph",
      ]);
      expect(editor.document[0].content).toMatchObject([{ text: "Before" }]);
      expect(editor.document[1]).toMatchObject({
        type: "codeBlock",
        props: { language: "typescript" },
        content: [{ text: source }],
      });
      expect(editor.document[2].content).toMatchObject([{ text: "After" }]);
      expect(JSON.stringify(editor.document)).not.toContain(
        "keep-notes-insert-code",
      );

      expect(editor.undo()).toBe(true);
      expect(editor.document).toMatchObject([
        { type: "paragraph", content: [{ text: "BeforeAfter" }] },
      ]);
    } finally {
      view.unmount();
    }
  });

  it("keeps an external HTML code block paste inside the active CodeMirror", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/external-html-code-block-into-code.md";
    const content = "```text\n\n```";
    const source = "first line\n  second line";
    setupSessionTab(path, { content });
    const session = renderRealSession(path, false, content);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const codeMirrorElement = await waitFor(() => {
        const element =
          session.view.container.querySelector<HTMLElement>(".cm-editor");
        expect(element).not.toBeNull();
        return element!;
      });
      const codeMirror = CodeMirrorView.findFromDOM(codeMirrorElement);
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? `<pre><code class="language-text">${source}</code></pre>`
              : type === "text/plain"
                ? source
                : "",
          types: ["text/html", "text/plain"],
        },
      });

      codeMirror!.focus();
      codeMirror!.contentDOM.dispatchEvent(event);

      await waitFor(() =>
        expect(codeMirror!.state.doc.toString()).toBe(source),
      );
      expect(session.runtime.current!.editor.document).toHaveLength(1);
    } finally {
      session.view.unmount();
    }
  });

  it("lets CodeMirror handle multiline markup paste without flattening it", () => {
    const insertInlineContent = vi.fn();
    const editor = { insertInlineContent } as never;
    const codeMirrorContent = document.createElement("div");
    codeMirrorContent.className = "cm-content";
    let handled = true;
    codeMirrorContent.addEventListener("paste", (event) => {
      handled = pasteMarkupAsPlainText(editor, event as ClipboardEvent);
    });
    const source = `<button
  type="button"
  class="comment-panel__action-more"
  :aria-label="$t('more')"
  @click.stop="toggleActionMenu()"
/>`;
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData: (type: string) => (type === "text/plain" ? source : ""),
        types: ["text/plain"],
      },
    });

    codeMirrorContent.dispatchEvent(event);

    expect(handled).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(insertInlineContent).not.toHaveBeenCalled();
  });

  it("preserves every line when pasting markup into a real code block", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/multiline-code-block-paste.md";
    const content = "```vue\n\n```";
    const source = `<button
  type="button"
  class="comment-panel__action-more"
  :aria-label="$t('more')"
  @click.stop="toggleActionMenu()"
/>`;
    setupSessionTab(path, { content });
    const session = renderRealSession(path, false, content);

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const codeMirrorElement = await waitFor(() => {
        const element =
          session.view.container.querySelector<HTMLElement>(".cm-editor");
        expect(element).not.toBeNull();
        return element!;
      });
      const codeMirror = CodeMirrorView.findFromDOM(codeMirrorElement);
      codeMirror!.focus();
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? source : ""),
          types: ["text/plain"],
        },
      });

      codeMirror!.contentDOM.dispatchEvent(event);

      await waitFor(() =>
        expect(codeMirror!.state.doc.toString()).toBe(source),
      );
      const serialized = await markdownMocks.actualSerializeMarkdown!(
        session.runtime.current!.editor,
        session.runtime.current!.editor.document,
      );
      expect(serialized).toBe(`\`\`\`vue\n${source}\n\`\`\`\n`);
    } finally {
      session.view.unmount();
    }
  });

  it("routes markup paste from the rich surface into the selected empty code block", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/selected-empty-code-block-paste.md";
    const content = "```vue\n\n```";
    const source = `<button
  type="button"
  class="comment-panel__action-more"
  :aria-label="$t('more')"
  @click.stop="toggleActionMenu()"
/>`;
    setupSessionTab(path, { content });
    const session = renderRealSession(path, false, content);

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const codeMirrorElement = await waitFor(() => {
        const element =
          session.view.container.querySelector<HTMLElement>(".cm-editor");
        expect(element).not.toBeNull();
        return element!;
      });
      const codeMirror = CodeMirrorView.findFromDOM(codeMirrorElement);
      expect(editor.getTextCursorPosition().block.type).toBe("codeBlock");
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? source : ""),
          types: ["text/plain"],
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(event);

      await waitFor(() =>
        expect(codeMirror!.state.doc.toString()).toBe(source),
      );
      expect(editor.document).toHaveLength(1);
    } finally {
      session.view.unmount();
    }
  });

  it("routes generic multiline paste from the rich surface into the selected empty code block", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/selected-empty-code-block-multiline-paste.md";
    const content = "```text\n\n```";
    const source = ["first line", "  second line", "third line"].join("\n");
    setupSessionTab(path, { content });
    const session = renderRealSession(path, false, content);

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const codeMirrorElement = await waitFor(() => {
        const element =
          session.view.container.querySelector<HTMLElement>(".cm-editor");
        expect(element).not.toBeNull();
        return element!;
      });
      const codeMirror = CodeMirrorView.findFromDOM(codeMirrorElement);
      expect(editor.getTextCursorPosition().block.type).toBe("codeBlock");
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? source : ""),
          types: ["text/plain"],
        },
      });
      Object.defineProperty(event, "target", {
        value: editor.prosemirrorView.dom,
      });

      const handled = pasteMarkupAsPlainText(editor, event as ClipboardEvent);

      expect(handled).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      await waitFor(() =>
        expect(codeMirror!.state.doc.toString()).toBe(source),
      );
      expect(editor.document).toHaveLength(1);
      const serialized = await markdownMocks.actualSerializeMarkdown!(
        editor,
        editor.document,
      );
      expect(serialized).toBe(`\`\`\`text\n${source}\n\`\`\`\n`);
    } finally {
      session.view.unmount();
    }
  });

  it("keeps ordinary rich text paste formatting", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/rich-text-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      markdownMocks.serializeMarkdown.mockClear();
      session.callbacks.onMarkdownChange.mockClear();
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        getData: (type: string) =>
          type === "text/html"
            ? "<strong>Title</strong>"
            : type === "text/plain"
              ? "Title"
              : "",
        types: ["text/html", "text/plain"],
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document[0].content).toEqual([
        { type: "text", text: "Title", styles: { bold: true } },
      ]);
    } finally {
      session.view.unmount();
    }
  });

  it("updates the outline immediately after rich paste in an untitled tab", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "keep-notes-untitled://tab-session";
    setupSessionTab(path, {
      filePath: null,
      pendingFilePath: null,
      content: "",
      wordCount: 0,
    });
    const session = renderRealSession(path, false, "");

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());

      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? "<h1>Pasted title</h1><p>Body</p>"
              : type === "text/plain"
                ? "Pasted title\nBody"
                : "",
          types: ["text/html", "text/plain"],
        },
      });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(useEditorStore.getState().outlineHeadingsByPath[path]).toEqual([
        {
          id: editor.document[0].id,
          text: "Pasted title",
          level: 1,
        },
      ]);
    } finally {
      session.view.unmount();
    }
  });

  it("preserves standard rich HTML structure when pasting into an empty tab", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const view = render(createElement(BlockNoteView, { editor }));
    const html = [
      "<h1>飞书机器人热点推送实现说明</h1>",
      "<p>本文说明项目的用户级飞书热点推送。</p>",
      "<ol><li><p>整体目标</p></li><li><p>全链路流程</p></li></ol>",
    ].join("");
    const plainText =
      "# 飞书机器人热点推送实现说明\n\n本文说明项目的用户级飞书热点推送。\n\n1. 整体目标\n2. 全链路流程";

    try {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? html
              : type === "text/plain"
                ? plainText
                : "",
          types: ["text/html", "text/plain"],
        },
      });

      expect(pasteExternalHTMLTables(editor, event as ClipboardEvent)).toBe(
        true,
      );
      expect(editor.document.map((block) => block.type)).toEqual([
        "heading",
        "paragraph",
        "numberedListItem",
        "numberedListItem",
      ]);
      expect(editor.document[0].content).toEqual([
        { type: "text", text: "飞书机器人热点推送实现说明", styles: {} },
      ]);
    } finally {
      view.unmount();
    }
  });

  it("replaces the initial empty paragraph when pasting copied rich blocks", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const sourceEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "heading", props: { level: 1 }, content: "标题" },
        { type: "bulletListItem", content: "列表1" },
        { type: "bulletListItem", content: "列表2" },
      ],
    });
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const sourceView = render(
      createElement(BlockNoteView, { editor: sourceEditor }),
    );
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );
    try {
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          new AllSelection(sourceEditor.prosemirrorView.state.doc),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });

      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document.map((block) => block.type)).toEqual([
        "heading",
        "bulletListItem",
        "bulletListItem",
      ]);
      expect(targetEditor.document.map((block) => block.content)).toEqual([
        [{ type: "text", text: "标题", styles: {} }],
        [{ type: "text", text: "列表1", styles: {} }],
        [{ type: "text", text: "列表2", styles: {} }],
      ]);
    } finally {
      sourceView.unmount();
      targetView.unmount();
    }
  });

  it("keeps headings when copying a whole document that contains tables and code", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const sourceEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "heading", props: { level: 1 }, content: "完整文档标题" },
        { type: "paragraph", content: "正文" },
        {
          type: "table",
          content: {
            type: "tableContent",
            rows: [
              { cells: ["变量", "说明"] },
              { cells: ["CRON_SECRET", "定时任务令牌"] },
            ],
          },
        },
        {
          type: "codeBlock",
          props: { language: "text" },
          content: "curl https://example.com",
        },
      ],
    });
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const sourceView = render(
      createElement(BlockNoteView, { editor: sourceEditor }),
    );
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          new AllSelection(sourceEditor.prosemirrorView.state.doc),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });

      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document.map((block) => block.type)).toEqual([
        "heading",
        "paragraph",
        "table",
        "codeBlock",
      ]);
      expect(targetEditor.document[0]?.content).toEqual([
        { type: "text", text: "完整文档标题", styles: {} },
      ]);
    } finally {
      sourceView.unmount();
      targetView.unmount();
    }
  });

  it("preserves multiline code blocks when pasting copied rich blocks into an empty tab", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const source = [
      "function greet(name: string) {",
      "  return `Hello, ${name}`;",
      "}",
    ].join("\n");
    const sourceEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "heading", props: { level: 2 }, content: "Example" },
        {
          type: "codeBlock",
          props: { language: "typescript" },
          content: source,
        },
      ],
    });
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const sourceView = render(
      createElement(BlockNoteView, { editor: sourceEditor }),
    );
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          new AllSelection(sourceEditor.prosemirrorView.state.doc),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });

      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document.map((block) => block.type)).toEqual([
        "heading",
        "codeBlock",
      ]);
      expect(targetEditor.document[1]).toMatchObject({
        type: "codeBlock",
        props: { language: "typescript" },
        content: [{ type: "text", text: source, styles: {} }],
      });
    } finally {
      sourceView.unmount();
      targetView.unmount();
    }
  });

  it("pastes text selected inside an internal code block as plain text", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const source = "const value = 1;\nconsole.log(value);";
    const selectedText = "value = 1";
    const sourceEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "typescript" },
          content: source,
        },
      ],
    });
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "Before " }],
    });
    const sourceView = render(
      createElement(BlockNoteView, { editor: sourceEditor }),
    );
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      let sourcePosition: number | null = null;
      sourceEditor.prosemirrorView.state.doc.descendants((node, position) => {
        if (node.isText && node.text === source) {
          sourcePosition = position;
          return false;
        }
        return sourcePosition === null;
      });
      expect(sourcePosition).not.toBeNull();
      const selectionStart = source.indexOf(selectedText);
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            sourceEditor.prosemirrorView.state.doc,
            sourcePosition! + selectionStart,
            sourcePosition! + selectionStart + selectedText.length,
          ),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);
      expect(clipboard.get("blocknote/html")).toContain("codeBlock");

      targetEditor.setTextCursorPosition(targetEditor.document[0], "end");
      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });

      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document).toHaveLength(1);
      expect(targetEditor.document[0]).toMatchObject({
        type: "paragraph",
        content: [{ text: `Before ${selectedText}` }],
      });
      expect(JSON.stringify(targetEditor.document)).not.toContain(
        "keep-notes-insert-code",
      );
    } finally {
      sourceView.unmount();
      targetView.unmount();
    }
  });

  it("restores copied code blocks when pasting at the end of an existing paragraph", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const source = [
      "function greet(name: string) {",
      "  return `Hello, ${name}`;",
      "}",
    ].join("\n");
    const secondSource = 'console.log(greet("Keep Notes"));';
    const sourceEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "codeBlock",
          props: { language: "typescript" },
          content: source,
        },
        { type: "paragraph", content: "Between blocks" },
        {
          type: "codeBlock",
          props: { language: "typescript" },
          content: secondSource,
        },
      ],
    });
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "Before" }],
    });
    const middleTargetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "BeforeAfter" }],
    });
    const sourceView = render(
      createElement(BlockNoteView, { editor: sourceEditor }),
    );
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );
    const middleTargetView = render(
      createElement(BlockNoteView, { editor: middleTargetEditor }),
    );
    configureRichTextUndoHistory(targetEditor);

    try {
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          new AllSelection(sourceEditor.prosemirrorView.state.doc),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);
      targetEditor.setTextCursorPosition(targetEditor.document[0], "end");
      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });

      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document.map((block) => block.type)).toEqual([
        "paragraph",
        "codeBlock",
        "paragraph",
        "codeBlock",
      ]);
      expect(targetEditor.document[0].content).toMatchObject([
        { text: "Before" },
      ]);
      expect(targetEditor.document[1]).toMatchObject({
        type: "codeBlock",
        props: { language: "typescript" },
        content: [{ text: source }],
      });
      expect(targetEditor.document[2].content).toMatchObject([
        { text: "Between blocks" },
      ]);
      expect(targetEditor.document[3]).toMatchObject({
        type: "codeBlock",
        props: { language: "typescript" },
        content: [{ text: secondSource }],
      });
      expect(
        targetEditor.document
          .map((block) => JSON.stringify(block.content))
          .join("\n"),
      ).not.toContain("keep-notes-insert-code");
      expect(targetEditor.undo()).toBe(true);
      expect(targetEditor.document).toMatchObject([
        { type: "paragraph", content: [{ text: "Before" }] },
      ]);
      expect(JSON.stringify(targetEditor.document)).not.toContain(
        "keep-notes-insert-code",
      );

      let middleTextPosition: number | null = null;
      middleTargetEditor.prosemirrorView.state.doc.descendants(
        (node, position) => {
          if (node.isText && node.text === "BeforeAfter") {
            middleTextPosition = position;
            return false;
          }
          return middleTextPosition === null;
        },
      );
      expect(middleTextPosition).not.toBeNull();
      middleTargetEditor.prosemirrorView.dispatch(
        middleTargetEditor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            middleTargetEditor.prosemirrorView.state.doc,
            middleTextPosition! + "Before".length,
          ),
        ),
      );
      const middlePasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(middlePasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });
      expect(
        pasteExternalHTMLTables(
          middleTargetEditor,
          middlePasteEvent as ClipboardEvent,
        ),
      ).toBe(true);
      expect(middleTargetEditor.document.map((block) => block.type)).toEqual([
        "paragraph",
        "codeBlock",
        "paragraph",
        "codeBlock",
        "paragraph",
      ]);
      expect(
        middleTargetEditor.document.map((block) =>
          JSON.stringify(block.content),
        ),
      ).not.toContain(expect.stringContaining("keep-notes-insert-code"));
    } finally {
      sourceView.unmount();
      targetView.unmount();
      middleTargetView.unmount();
    }
  });

  it("keeps inline-code boundary navigation after pasting copied blocks into an empty tab", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const sourceEditor = CoreEditorFactory.create({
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
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const sourceView = render(
      createElement(BlockNoteView, { editor: sourceEditor }),
    );
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          new AllSelection(sourceEditor.prosemirrorView.state.doc),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });
      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);

      const targetViewState = targetEditor.prosemirrorView;
      let codePosition: number | undefined;
      targetViewState.state.doc.descendants((node, position) => {
        if (node.isText && node.text === "code") codePosition = position;
        return true;
      });
      expect(codePosition).toBeTypeOf("number");

      const code = targetView.container.querySelector("code");
      expect(code).not.toBe(null);
      const click = new MouseEvent("click", { button: 0, bubbles: true });
      Object.defineProperty(click, "target", {
        configurable: true,
        value: code,
      });
      targetViewState.dispatch(
        targetViewState.state.tr.setSelection(
          TextSelection.create(
            targetViewState.state.doc,
            (codePosition as number) + 1,
          ),
        ),
      );
      targetViewState.someProp("handleClick", (handler) =>
        handler(targetViewState, (codePosition as number) + 1, click),
      );
      targetViewState.focus();

      const leftToCodeStart = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "ArrowLeft",
      });
      targetViewState.dom.dispatchEvent(leftToCodeStart);
      const leftToBoundary = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "ArrowLeft",
      });
      targetViewState.dom.dispatchEvent(leftToBoundary);
      expect(leftToBoundary.defaultPrevented).toBe(true);

      const dispatchTextInput = (text: string) => {
        const input = new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          data: text,
          inputType: "insertText",
        });
        const nativeInputAllowed = targetViewState.dom.dispatchEvent(input);
        if (nativeInputAllowed) {
          targetViewState.dispatch(targetViewState.state.tr.insertText(text));
        }
        targetViewState.dom.dispatchEvent(
          new Event("input", { bubbles: true }),
        );
      };

      dispatchTextInput("2");
      const rightToCodeStart = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "ArrowRight",
      });
      targetViewState.dom.dispatchEvent(rightToCodeStart);
      dispatchTextInput("1");

      expect(targetEditor.document[0].content).toEqual([
        { type: "text", text: "prefix2", styles: {} },
        { type: "text", text: "1code", styles: { code: true } },
      ]);
    } finally {
      sourceView.unmount();
      targetView.unmount();
    }
  });

  it("lets BlockNote handle its internal table clipboard data", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const getData = vi.fn((type: string) =>
      type === "text/html"
        ? "<table><tbody><tr><td>Internal cell</td></tr></tbody></table>"
        : "",
    );
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        getData,
        types: ["blocknote/html", "text/html", "text/plain"],
      },
    });
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "Paste target" }],
    });
    render(createElement(BlockNoteView, { editor }));

    expect(pasteExternalHTMLTables(editor, event as ClipboardEvent)).toBe(
      false,
    );
    expect(editor.document).toHaveLength(1);
    expect(editor.document[0].content).toEqual([
      {
        type: "text",
        text: "Paste target",
        styles: {},
      },
    ]);
  });

  it("pastes copied table cell text into an empty list item", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/table-text-empty-list-paste.md";
    const selectedText = "保护内部分发接口";
    setupSessionTab(path);
    const session = renderRealSession(
      path,
      false,
      [
        "* ",
        "",
        "| 变量 | 用途 | 本地是否需要 |",
        "| --- | --- | --- |",
        `| NOTIFICATION_DISPATCH_TOKEN | ${selectedText} | 本地完整链路 |`,
      ].join("\n"),
    );

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const target = editor.document.find(
        (block) =>
          block.type === "bulletListItem" &&
          Array.isArray(block.content) &&
          block.content.length === 0,
      );
      expect(target).toBeDefined();

      let selectedTextPosition: number | null = null;
      editor.prosemirrorState.doc.descendants((node, position) => {
        if (node.isText && node.text === selectedText) {
          selectedTextPosition = position;
          return false;
        }
        return selectedTextPosition === null;
      });
      expect(selectedTextPosition).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            selectedTextPosition!,
            selectedTextPosition! + selectedText.length,
          ),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(copyEvent);
      expect(clipboard.get("text/plain")).toBe(`${selectedText}\n`);
      expect(clipboard.has("blocknote/html")).toBe(true);

      editor.setTextCursorPosition(target!.id, "start");
      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(pasteEvent);

      expect(editor.getBlock(target!.id)?.content).toEqual([
        {
          type: "text",
          text: selectedText,
          styles: {},
        },
      ]);
    } finally {
      session.view.unmount();
    }
  });

  it("preserves a complete table selected by dragging across all cell text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/complete-table-text-selection.md";
    const source = [
      "| `Header A` | Header B |",
      "| --- | --- |",
      "| Value A | Value B |",
    ].join("\n");
    setupSessionTab(path, { content: source, wordCount: source.length });
    const session = renderRealSession(path, false, source);
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const sourceEditor = session.runtime.current!.editor;
      await waitFor(() => expect(sourceEditor.document[0]?.type).toBe("table"));

      const textPositions: Array<{ from: number; to: number }> = [];
      sourceEditor.prosemirrorView.state.doc.descendants((node, position) => {
        if (node.isText) {
          textPositions.push({ from: position, to: position + node.nodeSize });
        }
        return true;
      });
      expect(textPositions).toHaveLength(4);
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            sourceEditor.prosemirrorView.state.doc,
            textPositions[0].from,
            textPositions.at(-1)!.to,
          ),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          getData: (type: string) => clipboard.get(type) ?? "",
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);
      expect(clipboard.has("blocknote/html")).toBe(false);
      expect(clipboard.get("text/html")).toContain("<table>");

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });
      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document).toHaveLength(1);
      expect(targetEditor.document[0]).toMatchObject({
        type: "table",
        content: {
          rows: [
            {
              cells: [
                { content: [{ text: "Header A", styles: { code: true } }] },
                { content: [{ text: "Header B" }] },
              ],
            },
            {
              cells: [
                { content: [{ text: "Value A" }] },
                { content: [{ text: "Value B" }] },
              ],
            },
          ],
        },
      });
    } finally {
      session.view.unmount();
      targetView.unmount();
    }
  });

  it("pastes a partial internal table cell selection as plain text", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const sourceEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        {
          type: "table",
          content: {
            type: "tableContent",
            rows: [
              { cells: ["Header A", "Header B"] },
              { cells: ["Value A", "Value B"] },
            ],
          },
        },
      ],
    });
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const sourceView = render(
      createElement(BlockNoteView, { editor: sourceEditor }),
    );
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      const cellPositions: number[] = [];
      sourceEditor.prosemirrorView.state.doc.descendants((node, position) => {
        if (
          node.type.name === "tableCell" ||
          node.type.name === "tableHeader"
        ) {
          cellPositions.push(position);
        }
        return true;
      });
      expect(cellPositions).toHaveLength(4);
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          CellSelection.create(
            sourceEditor.prosemirrorView.state.doc,
            cellPositions[0],
            cellPositions[1],
          ),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);
      expect(clipboard.get("text/html")).toContain("<table>");

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });

      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document).toHaveLength(1);
      expect(targetEditor.document[0]).toMatchObject({
        type: "paragraph",
        content: [{ text: "Header A\tHeader B" }],
      });
    } finally {
      sourceView.unmount();
      targetView.unmount();
    }
  });

  it("keeps an empty quote when pasting text copied from a list item", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/list-text-empty-quote-paste.md";
    const selectedText = "测试列表利用";
    setupSessionTab(path);
    const session = renderRealSession(
      path,
      false,
      ["> ", "", `* ${selectedText}`, "* 列表1", "* 列表2"].join("\n"),
    );

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const target = editor.document.find(
        (block) =>
          block.type === "quote" &&
          Array.isArray(block.content) &&
          block.content.length === 0,
      );
      expect(target).toBeDefined();

      let selectedTextPosition: number | null = null;
      editor.prosemirrorState.doc.descendants((node, position) => {
        if (node.isText && node.text === selectedText) {
          selectedTextPosition = position;
          return false;
        }
        return selectedTextPosition === null;
      });
      expect(selectedTextPosition).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            selectedTextPosition!,
            selectedTextPosition! + selectedText.length,
          ),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(copyEvent);
      expect(clipboard.get("text/plain")).toBe(`${selectedText}\n`);
      expect(clipboard.has("blocknote/html")).toBe(true);

      editor.setTextCursorPosition(target!.id, "start");
      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(pasteEvent);

      expect(editor.getBlock(target!.id)).toMatchObject({
        type: "quote",
        content: [
          {
            type: "text",
            text: selectedText,
            styles: {},
          },
        ],
      });
      expect(
        editor.document.filter((block) => block.type === "bulletListItem"),
      ).toHaveLength(3);
    } finally {
      session.view.unmount();
    }
  });

  it("keeps a quote when replacing all of its text with copied list text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/list-text-full-quote-selection-paste.md";
    const quoteText = "测试列表利用列表1";
    const selectedText = "列表1";
    setupSessionTab(path);
    const session = renderRealSession(
      path,
      false,
      [
        `> ${quoteText}`,
        "",
        "* 测试列表利用",
        `* ${selectedText}`,
        "* 列表2",
      ].join("\n"),
    );

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const target = editor.document.find((block) => block.type === "quote");
      expect(target).toBeDefined();

      let sourcePosition: number | null = null;
      editor.prosemirrorState.doc.descendants((node, position) => {
        if (node.isText && node.text === selectedText) {
          sourcePosition = position;
          return false;
        }
        return sourcePosition === null;
      });
      expect(sourcePosition).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            sourcePosition!,
            sourcePosition! + selectedText.length,
          ),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(copyEvent);
      expect(clipboard.get("text/plain")).toBe(`${selectedText}\n`);

      let targetPosition: number | null = null;
      editor.prosemirrorState.doc.descendants((node, position) => {
        if (node.isText && node.text === quoteText) {
          targetPosition = position;
          return false;
        }
        return targetPosition === null;
      });
      expect(targetPosition).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            targetPosition!,
            targetPosition! + quoteText.length,
          ),
        ),
      );

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(pasteEvent);

      expect(editor.getBlock(target!.id)).toMatchObject({
        type: "quote",
        content: [
          {
            type: "text",
            text: selectedText,
            styles: {},
          },
        ],
      });
      expect(
        editor.document.filter((block) => block.type === "bulletListItem"),
      ).toHaveLength(3);
    } finally {
      session.view.unmount();
    }
  });

  it("keeps a quote when replacing all of its text with copied paragraph text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/paragraph-text-full-quote-selection-paste.md";
    const quoteText = "引用内容";
    const selectedText = "普通文案";
    setupSessionTab(path);
    const session = renderRealSession(
      path,
      false,
      [
        "# 测试",
        "",
        `> ${quoteText}`,
        "",
        "* 测试列表利用",
        "* 列表1",
        "* 列表2",
        "",
        selectedText,
      ].join("\n"),
    );

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const target = editor.document.find((block) => block.type === "quote");
      expect(target).toBeDefined();

      let sourcePosition: number | null = null;
      editor.prosemirrorState.doc.descendants((node, position) => {
        if (node.isText && node.text === selectedText) {
          sourcePosition = position;
          return false;
        }
        return sourcePosition === null;
      });
      expect(sourcePosition).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            sourcePosition!,
            sourcePosition! + selectedText.length,
          ),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(copyEvent);
      expect(clipboard.get("text/plain")).toBe(`${selectedText}\n`);
      expect(clipboard.has("blocknote/html")).toBe(true);

      let targetPosition: number | null = null;
      editor.prosemirrorState.doc.descendants((node, position) => {
        if (node.isText && node.text === quoteText) {
          targetPosition = position;
          return false;
        }
        return targetPosition === null;
      });
      expect(targetPosition).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            targetPosition!,
            targetPosition! + quoteText.length,
          ),
        ),
      );

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(pasteEvent);

      expect(editor.getBlock(target!.id)).toMatchObject({
        type: "quote",
        content: [
          {
            type: "text",
            text: selectedText,
            styles: {},
          },
        ],
      });
      expect(
        editor.document.filter((block) => block.type === "bulletListItem"),
      ).toHaveLength(3);
    } finally {
      session.view.unmount();
    }
  });

  it("converts an external HTML table instead of pasting its Markdown-like plain text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/rich-table-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        getData: (type: string) =>
          type === "text/html"
            ? [
                "<table>",
                "<thead><tr><th>Key</th><th>英语</th></tr></thead>",
                "<tbody><tr><td>vip_unlock_short_dramas</td><td>Get VIP to Unlock All Popular Short Dramas!</td></tr></tbody>",
                "</table>",
              ].join("")
            : type === "text/plain"
              ? "Key\t英语\nvip_unlock_short_dramas\tGet VIP to Unlock All Popular Short Dramas!"
              : "",
        types: ["text/html", "text/plain"],
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document).toHaveLength(1);
      expect(editor.document[0]).toMatchObject({
        type: "table",
        content: {
          headerRows: 1,
          rows: [
            {
              cells: [
                { type: "tableCell", content: [{ text: "Key" }] },
                { type: "tableCell", content: [{ text: "英语" }] },
              ],
            },
            {
              cells: [
                {
                  type: "tableCell",
                  content: [{ text: "vip_unlock_short_dramas" }],
                },
                {
                  type: "tableCell",
                  content: [
                    { text: "Get VIP to Unlock All Popular Short Dramas!" },
                  ],
                },
              ],
            },
          ],
        },
      });
    } finally {
      session.view.unmount();
    }
  });

  it("pastes an external HTML fragment selected inside a table cell as inline text", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const view = render(createElement(BlockNoteView, { editor }));

    try {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? [
                  "<table><tbody><tr><td>Before ",
                  "<!--StartFragment--><strong>Selected text</strong><!--EndFragment-->",
                  " after</td></tr></tbody></table>",
                ].join("")
              : type === "text/plain"
                ? "Selected text"
                : "",
          types: ["text/html", "text/plain"],
        },
      });

      expect(pasteExternalHTMLTables(editor, event as ClipboardEvent)).toBe(
        true,
      );
      expect(editor.document).toHaveLength(1);
      expect(editor.document[0]).toMatchObject({
        type: "paragraph",
        content: [{ text: "Selected text", styles: { bold: true } }],
      });
    } finally {
      view.unmount();
    }
  });

  it("keeps the pasted four-column table identical in rich text and Markdown source", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/four-column-rich-table-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? [
                  "<table><thead><tr>",
                  "<th>2</th><th>32</th><th>434324234234234</th><th>4324</th>",
                  "</tr></thead><tbody>",
                  "<tr><td>111</td><td>232323</td><td>23423</td><td>42344234</td></tr>",
                  "<tr><td>aa</td><td>234234234234</td><td>423424324</td><td>22</td></tr>",
                  "</tbody></table>",
                ].join("")
              : "2\t32\t434324234234234\t4324\n111\t232323\t23423\t42344234\naa\t234234234234\t423424324\t22",
          types: ["text/html", "text/plain"],
        },
      });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document).toHaveLength(1);
      expect(editor.document[0].type).toBe("table");
      const serialized = await markdownMocks.actualSerializeMarkdown!(
        editor,
        editor.document,
      );
      expect(serialized).toBe(
        [
          "| 2          | 32           | 434324234234234 | 4324       |",
          "| ---------- | ------------ | --------------- | ---------- |",
          "| 111        | 232323       | 23423           | 42344234   |",
          "| aa         | 234234234234 | 423424324       | 22         |",
          "",
        ].join("\n"),
      );
      session.callbacks.onMarkdownChange.mockClear();
      await session.runtime.current!.serializePendingChange();
      expect(session.callbacks.onMarkdownChange).toHaveBeenCalledWith(
        serialized.trimEnd(),
      );

      const reopenedBlocks = await editor.tryParseMarkdownToBlocks(serialized);
      expect(reopenedBlocks).toHaveLength(1);
      expect(reopenedBlocks[0].type).toBe("table");
      expect(reopenedBlocks[0].content).toMatchObject({
        headerRows: 1,
      });
      const table = reopenedBlocks[0];
      if (table.type !== "table") throw new Error("Expected table");
      expect(
        table.content.rows.map((row) => {
          const cell = row.cells[0];
          const content = Array.isArray(cell) ? cell : cell.content;
          return content[0]?.type === "text" ? content[0].text : "";
        }),
      ).toEqual(["2", "111", "aa"]);
    } finally {
      session.view.unmount();
    }
  });

  it("serializes multiline cells from an external HTML table without breaking the table", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/multiline-rich-table-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? [
                  "<table>",
                  "<thead><tr><th>Key</th><th>Description</th></tr></thead>",
                  "<tbody><tr><td>welcome</td><td><p>First line</p><p>Second line</p></td></tr></tbody>",
                  "</table>",
                ].join("")
              : type === "text/plain"
                ? "Key\tDescription\nwelcome\tFirst line\nSecond line"
                : "",
          types: ["text/html", "text/plain"],
        },
      });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      const serialized = await markdownMocks.actualSerializeMarkdown!(
        editor,
        editor.document,
      );
      expect(serialized).toContain("First line<br>Second line");
      expect(serialized).not.toContain("First line\\\nSecond line");
    } finally {
      session.view.unmount();
    }
  });

  it("uses the first row as the Markdown header for an external table without th cells", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/headerless-rich-table-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? [
                  "<table><tbody>",
                  "<tr><td>Key</td><td>Description</td></tr>",
                  "<tr><td>welcome</td><td>Hello</td></tr>",
                  "</tbody></table>",
                ].join("")
              : type === "text/plain"
                ? "Key\tDescription\nwelcome\tHello"
                : "",
          types: ["text/html", "text/plain"],
        },
      });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document[0]).toMatchObject({
        type: "table",
        content: { headerRows: 1, rows: [{}, {}] },
      });
      const serialized = await markdownMocks.actualSerializeMarkdown!(
        editor,
        editor.document,
      );
      const reopenedBlocks = await editor.tryParseMarkdownToBlocks(serialized);
      expect(reopenedBlocks).toHaveLength(1);
      expect(reopenedBlocks[0]).toMatchObject({
        type: "table",
        content: { rows: [{}, {}] },
      });
    } finally {
      session.view.unmount();
    }
  });

  it("keeps pipe-delimited text when pasted cells contain empty HTML blocks", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/empty-leading-table-cell-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? [
                  "<table><tbody>",
                  "<tr><td>语言标识</td><td>Description</td></tr>",
                  "<tr><td>en</td><td><div><br></div><div>| Watch {movie_name} now! |</div></td></tr>",
                  "</tbody></table>",
                ].join("")
              : type === "text/plain"
                ? "语言标识\tDescription\nen\t| Watch {movie_name} now! |"
                : "",
          types: ["text/html", "text/plain"],
        },
      });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      const serialized = await markdownMocks.actualSerializeMarkdown!(
        editor,
        editor.document,
      );
      expect(serialized).toMatch(
        /\|\s*en\s*\|\s*\\\|\s*Watch \{movie_name\} now!\s*\\\|\s*\|/u,
      );
      expect(serialized).not.toContain("| en | \n");
      expect(serialized).not.toContain("\n\nWatch");

      const reopenedBlocks = await editor.tryParseMarkdownToBlocks(serialized);
      expect(reopenedBlocks).toHaveLength(1);
      expect(reopenedBlocks[0]).toMatchObject({
        type: "table",
        content: {
          rows: [
            {},
            {
              cells: [
                { content: [{ text: "en" }] },
                { content: [{ text: "| Watch {movie_name} now! |" }] },
              ],
            },
          ],
        },
      });
    } finally {
      session.view.unmount();
    }
  });

  it("preserves rich text blocks surrounding an external HTML table", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/mixed-rich-table-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        getData: (type: string) =>
          type === "text/html"
            ? [
                "<h2><strong>Content load failed</strong></h2>",
                "<p>Loading logic: show the fallback and open the recharge page.</p>",
                "<ul><li>Retry request</li><li>Open recharge page</li></ul>",
                "<table>",
                "<thead><tr><th>Key</th><th>English</th></tr></thead>",
                "<tbody><tr><td>vip_unlock_short_dramas</td><td>Get VIP</td></tr></tbody>",
                "</table>",
              ].join("")
            : type === "text/plain"
              ? [
                  "Content load failed",
                  "Loading logic: show the fallback and open the recharge page.",
                  "Retry request",
                  "Open recharge page",
                  "Key",
                  "English",
                  "vip_unlock_short_dramas",
                  "Get VIP",
                ].join("\n")
              : "",
        types: ["text/html", "text/plain"],
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document.map((block) => block.type)).toEqual([
        "heading",
        "paragraph",
        "bulletListItem",
        "bulletListItem",
        "table",
      ]);
      expect(editor.document[0]).toMatchObject({
        type: "heading",
        content: [{ text: "Content load failed" }],
      });
      expect(editor.document[1]).toMatchObject({
        type: "paragraph",
        content: [
          {
            text: "Loading logic: show the fallback and open the recharge page.",
          },
        ],
      });
      expect(editor.document[2]).toMatchObject({
        type: "bulletListItem",
        content: [{ text: "Retry request" }],
      });
      expect(editor.document[4]).toMatchObject({
        type: "table",
        content: {
          rows: [
            {
              cells: [
                { content: [{ text: "Key" }] },
                { content: [{ text: "English" }] },
              ],
            },
            {
              cells: [
                { content: [{ text: "vip_unlock_short_dramas" }] },
                { content: [{ text: "Get VIP" }] },
              ],
            },
          ],
        },
      });
    } finally {
      session.view.unmount();
    }
  });

  it("preserves lists, code blocks, and tables from one rich text paste", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/complete-rich-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        getData: (type: string) =>
          type === "text/html"
            ? [
                "<h2>Release checklist</h2>",
                "<ul><li>Run tests</li><li>Build application</li></ul>",
                '<pre><code class="language-typescript">const ready = true;\nconsole.log(ready);</code></pre>',
                "<table>",
                "<thead><tr><th>Step</th><th>Status</th></tr></thead>",
                "<tbody><tr><td>Tests</td><td>Passed</td></tr></tbody>",
                "</table>",
              ].join("")
            : type === "text/plain"
              ? [
                  "Release checklist",
                  "Run tests",
                  "Build application",
                  "const ready = true;",
                  "console.log(ready);",
                  "Step",
                  "Status",
                  "Tests",
                  "Passed",
                ].join("\n")
              : "",
        types: ["text/html", "text/plain"],
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document.map((block) => block.type)).toEqual([
        "heading",
        "bulletListItem",
        "bulletListItem",
        "codeBlock",
        "table",
      ]);
      expect(editor.document[3]).toMatchObject({
        type: "codeBlock",
        props: { language: "typescript" },
        content: [
          {
            text: "const ready = true;\nconsole.log(ready);",
          },
        ],
      });
      expect(editor.document[4]).toMatchObject({
        type: "table",
        content: {
          rows: [
            {
              cells: [
                { content: [{ text: "Step" }] },
                { content: [{ text: "Status" }] },
              ],
            },
            {
              cells: [
                { content: [{ text: "Tests" }] },
                { content: [{ text: "Passed" }] },
              ],
            },
          ],
        },
      });
    } finally {
      session.view.unmount();
    }
  });

  it("pastes TSX copied from VS Code as literal text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/tsx-image-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");
    const source = `<img
  src={iconDataUrl}
  alt=""
  aria-hidden="true"
  draggable={false}
  onError={() => setHasImageError(true)}
  className={cn("shrink-0 object-contain", className)}
/>`;

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const insertInlineContent = vi.spyOn(editor, "insertInlineContent");
      const pasteText = vi.spyOn(editor, "pasteText");
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        getData: (type: string) =>
          type === "text/plain"
            ? source
            : type === "vscode-editor-data"
              ? JSON.stringify({ mode: "typescriptreact" })
              : "",
        types: ["vscode-editor-data", "text/plain"],
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      await waitFor(() => {
        expect(
          editor.document.some((block) => block.type === "codeBlock"),
        ).toBe(false);
        let hardBreakCount = 0;
        editor.prosemirrorState.doc.descendants((node) => {
          if (node.type.name === "hardBreak") hardBreakCount += 1;
        });
        expect(hardBreakCount).toBe(source.split("\n").length - 1);
        expect(
          editor.prosemirrorState.doc.textBetween(
            0,
            editor.prosemirrorState.doc.content.size,
            "\n",
            "\n",
          ),
        ).toBe(source);
      });
      const serialized = await markdownMocks.actualSerializeMarkdown!(
        editor,
        editor.document,
      );
      expect(serialized).not.toContain("\\\n");
      expect(serialized.trim()).toBe(source);
      expect(insertInlineContent).toHaveBeenCalledOnce();
      expect(insertInlineContent).toHaveBeenCalledWith(source);
      expect(pasteText).not.toHaveBeenCalled();
      await act(async () => {
        await session.runtime.current!.serializePendingChange();
      });
      expect(session.callbacks.onMarkdownChange).toHaveBeenLastCalledWith(
        source,
      );
    } finally {
      session.view.unmount();
    }
  });

  it("pastes generic HTML source as literal text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/html-source-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");
    const source = `<section class="card">
  <h2>Title</h2>
  <p>Content</p>
</section>`;

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        getData: (type: string) =>
          type === "text/html" || type === "text/plain" ? source : "",
        types: ["text/html", "text/plain"],
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document.some((block) => block.type === "codeBlock")).toBe(
        false,
      );
      expect(
        editor.prosemirrorState.doc.textBetween(
          0,
          editor.prosemirrorState.doc.content.size,
          "\n",
          "\n",
        ),
      ).toBe(source);
    } finally {
      session.view.unmount();
    }
  });

  it("keeps synced HTML source literal after the rich editor reloads", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/html-source-sync.md";
    const source = `<section class="card">
  <h2>Title</h2>
  <p>Content</p>
</section>`;
    setupSessionTab(path, { content: source });
    const session = renderRealSession(path, false, source);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;

      expect(
        editor.prosemirrorState.doc.textBetween(
          0,
          editor.prosemirrorState.doc.content.size,
          "\n",
          "\n",
        ),
      ).toBe(source);
      expect(editor.document.some((block) => block.type === "heading")).toBe(
        false,
      );
    } finally {
      session.view.unmount();
    }
  });

  it("pastes a Vue template as literal text without VS Code metadata", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/vue-html-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");
    const source = `<NuxtLink
  v-for="tag in displayTags"
  :key="**getTagKey**(tag)"
  class="pc-movie-detail-card__tag"
  :to="**getTagUrl**(tag)"
  :title="tag.tag_name"
>
  {{ tag.tag_name }}
</NuxtLink>`;

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        getData: (type: string) =>
          type === "text/html" || type === "text/plain" ? source : "",
        types: ["text/html", "text/plain"],
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(editor.document.some((block) => block.type === "codeBlock")).toBe(
        false,
      );
      expect(
        editor.prosemirrorState.doc.textBetween(
          0,
          editor.prosemirrorState.doc.content.size,
          "\n",
          "\n",
        ),
      ).toBe(source);
    } finally {
      session.view.unmount();
    }
  });

  it("pastes a self-closing component from VS Code as literal text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/vue-component-paste.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");
    const source = `<GoogleAdsenseBanner\n  :ad-slot="googleAdsenseConfig.comment.pcBanner.slot"\n  ad-format="horizontal"\n  :ad-full-width-responsive="true"\n  :wrapper-class="{ 'adsense-banner--pc': true }"\n/>`;

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        getData: (type: string) =>
          type === "text/plain"
            ? source
            : type === "vscode-editor-data"
              ? JSON.stringify({ mode: "vue" })
              : "",
        types: ["vscode-editor-data", "text/plain"],
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });

      act(() => {
        editor.prosemirrorView.dom.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(true);
      expect(editor.document.some((block) => block.type === "codeBlock")).toBe(
        false,
      );
      expect(
        editor.prosemirrorState.doc.textBetween(
          0,
          editor.prosemirrorState.doc.content.size,
          "\n",
          "\n",
        ),
      ).toBe(source);
    } finally {
      session.view.unmount();
    }
  });
});

describe("BlockNoteEditor markup copy", () => {
  it("repairs a native table selection when the editor selection is empty", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const path = "C:/notes/native-table-copy.md";
    const source = [
      "# Feishu notification",
      "",
      "| Variable | Required |",
      "| --- | --- |",
      "| `CRON_SECRET` | Yes |",
      "| `FEISHU_BOT_SECRET` | No |",
    ].join("\n");
    setupSessionTab(path, { content: source, wordCount: source.length });
    const session = renderRealSession(path, false, source);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const table = editor.prosemirrorView.dom.querySelector("table");
      expect(table).not.toBeNull();
      const firstText = table?.querySelector("th p, td p")?.firstChild;
      const lastText = table?.querySelector("td:last-child p")?.firstChild;
      expect(firstText).toBeInstanceOf(Text);
      expect(lastText).toBeInstanceOf(Text);
      if (!firstText || !lastText) return;

      const nativeSelection = window.getSelection()!;
      nativeSelection.removeAllRanges();
      const range = document.createRange();
      range.setStart(firstText, 0);
      range.setEnd(lastText, lastText.textContent?.length ?? 0);
      nativeSelection.addRange(range);

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(clipboard.get("text/html")).toContain("<table>");
      expect(clipboard.get("text/plain")).toContain("CRON_SECRET");

      const targetEditor = CoreEditorFactory.create({
        schema: editorSchema,
        initialContent: [{ type: "paragraph", content: "" }],
      });
      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });

      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document).toHaveLength(1);
      expect(targetEditor.document[0]?.type).toBe("table");
    } finally {
      window.getSelection()?.removeAllRanges();
      session.view.unmount();
    }
  });

  it("repairs a native selection that ends inside CodeMirror", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const path = "C:/notes/native-code-copy.md";
    const source = [
      "# Feishu notification",
      "",
      "Rich text before the code block.",
      "",
      "```json",
      '{"enabled": true}',
      "```",
    ].join("\n");
    setupSessionTab(path, { content: source, wordCount: source.length });
    const session = renderRealSession(path, false, source);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const headingText =
        editor.prosemirrorView.dom.querySelector(
          ".bn-inline-content",
        )?.firstChild;
      const codeLine = editor.prosemirrorView.dom.querySelector<HTMLElement>(
        ".cm-content .cm-line",
      );
      expect(headingText).toBeInstanceOf(Text);
      expect(codeLine).not.toBeNull();
      if (!headingText || !codeLine) return;

      const nativeSelection = window.getSelection()!;
      nativeSelection.removeAllRanges();
      const range = document.createRange();
      range.setStart(headingText, 0);
      range.setEnd(codeLine, codeLine.childNodes.length);
      nativeSelection.addRange(range);

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(clipboard.get("text/html")).toContain("<h1");
      expect(clipboard.get("text/html")).toContain("<pre>");
      expect(clipboard.get("text/plain")).toContain('{"enabled": true}');
    } finally {
      window.getSelection()?.removeAllRanges();
      session.view.unmount();
    }
  });

  it("writes rich HTML when the browser selection is ahead of the editor selection", () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const editor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [
        { type: "heading", props: { level: 1 }, content: "标题" },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "加粗", styles: { bold: true } },
            { type: "text", text: "正文", styles: {} },
          ],
        },
        { type: "numberedListItem", content: "列表" },
      ],
    });
    const view = render(createElement(BlockNoteView, { editor }));
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      const inlineContents =
        editor.prosemirrorView.dom.querySelectorAll(".bn-inline-content");
      const firstText = inlineContents[0]?.firstChild;
      const lastText = inlineContents[inlineContents.length - 1]?.firstChild;
      expect(firstText).toBeInstanceOf(Text);
      expect(lastText).toBeInstanceOf(Text);
      if (!firstText || !lastText) return;

      const nativeSelection = window.getSelection()!;
      nativeSelection.removeAllRanges();
      const range = document.createRange();
      range.setStart(firstText, 0);
      range.setEnd(lastText, lastText.textContent?.length ?? 0);
      nativeSelection.addRange(range);

      const setData = vi.fn();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: { clearData: vi.fn(), setData },
      });

      expect(
        copyMarkupSelectionAsPlainText(editor, copyEvent as ClipboardEvent),
      ).toBe(true);
      expect(copyEvent.defaultPrevented).toBe(true);
      const html = setData.mock.calls.find(
        ([type]) => type === "text/html",
      )?.[1];
      if (typeof html !== "string") throw new Error("Rich HTML was not copied");
      expect(html).toEqual(expect.stringContaining("<h1"));
      expect(html).toEqual(expect.stringContaining("<strong>"));
      expect(html).toEqual(
        expect.stringContaining('data-content-type="numberedListItem"'),
      );

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) =>
            type === "text/html"
              ? html
              : type === "text/plain"
                ? "标题加粗正文列表"
                : "",
          types: ["text/html", "text/plain"],
        },
      });
      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document.map((block) => block.type)).toEqual([
        "heading",
        "paragraph",
        "numberedListItem",
      ]);
    } finally {
      window.getSelection()?.removeAllRanges();
      view.unmount();
      targetView.unmount();
    }
  });

  it("preserves markup line breaks when copying from rich text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/rich-markup-copy.md";
    const source = `<button
  type="button"
  class="comment-panel__action-more"
  :aria-label="$t('more')"
  @click.stop="toggleActionMenu()"
/>`;
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? source : ""),
          types: ["text/plain"],
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(pasteEvent);
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            3,
            editor.prosemirrorView.state.doc.content.size - 3,
          ),
        ),
      );
      const setData = vi.fn();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: { clearData: vi.fn(), setData },
      });

      editor.prosemirrorView.dom.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(setData).toHaveBeenCalledWith("text/plain", source);
    } finally {
      session.view.unmount();
    }
  });

  it("preserves braced source line breaks when copying from rich text", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/rich-css-copy.md";
    const source = [
      ":deep(.recommend-tag) {",
      "  border: 0;",
      "  border-radius: 0;",
      "  background: rgba(251, 56, 103, 0.1);",
      "  color: #fb3867;",
      "  font-family: 'PingFang SC', sans-serif;",
      "  font-size: 0.24rem;",
      "  line-height: 1;",
      "  padding: 0.05rem 0.16rem;",
      "}",
    ].join("\n");
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      vi.stubGlobal("ClipboardEvent", Event);
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => (type === "text/plain" ? source : ""),
          types: ["text/plain"],
        },
      });
      editor.prosemirrorView.dom.dispatchEvent(pasteEvent);
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            3,
            editor.prosemirrorView.state.doc.content.size - 3,
          ),
        ),
      );
      const setData = vi.fn();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: { clearData: vi.fn(), setData },
      });

      editor.prosemirrorView.dom.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(setData).toHaveBeenCalledWith(
        "text/plain",
        source.replaceAll("\n  ", "\n"),
      );
    } finally {
      session.view.unmount();
    }
  });

  it("keeps rich clipboard formats when copying multiline formatted content", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const path = "C:/notes/multiline-formatted-copy.md";
    const source = "# Title\n\n**Bold text** with {braces}";
    setupSessionTab(path, { content: source, wordCount: source.length });
    const session = renderRealSession(path, false, source);
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const sourceEditor = session.runtime.current!.editor;
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          new AllSelection(sourceEditor.prosemirrorView.state.doc),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);

      expect(clipboard.has("blocknote/html")).toBe(true);
      expect(clipboard.get("text/html")).toContain("<strong>");
      expect(clipboard.get("text/plain")).toContain("Title");
      expect(clipboard.get("text/plain")).toContain("braces");

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });

      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);
      expect(targetEditor.document.map((block) => block.type)).toEqual([
        "heading",
        "paragraph",
      ]);
      expect(targetEditor.document[1].content).toEqual([
        { type: "text", text: "Bold text", styles: { bold: true } },
        { type: "text", text: " with {braces}", styles: {} },
      ]);
    } finally {
      session.view.unmount();
      targetView.unmount();
    }
  });

  it("preserves a mixed document selection ending inside a code block", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);

    const markdown = [
      "# 飞书机器人热点推送",
      "",
      "本文说明 `ai-hot-trend` 当前已接入的飞书群机器人热点推送。",
      "",
      "## 适用范围",
      "",
      "- 推送目标是飞书群里的自定义机器人。",
      "- 需要取得 Webhook 地址。",
      "",
      "```json",
      "{",
      '  "path": "/api/notify/feishu/daily",',
      '  "schedule": "0 1 * * *"',
      "}",
      "```",
      "",
      "| 变量 | 用途 | 本地是否需要 |",
      "| --- | --- | --- |",
      "| `CRON_SECRET` | Vercel Cron 调度令牌 | 必填 |",
      "| `FEISHU_BOT_SECRET` | 飞书签名密钥 | 可选 |",
      "",
      "## 本地验证",
      "",
      "```bash",
      "pnpm dev",
      "```",
    ].join("\n");
    const sourceEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const targetEditor = CoreEditorFactory.create({
      schema: editorSchema,
      initialContent: [{ type: "paragraph", content: "" }],
    });
    const sourceView = render(
      createElement(BlockNoteView, { editor: sourceEditor }),
    );
    const targetView = render(
      createElement(BlockNoteView, { editor: targetEditor }),
    );

    try {
      sourceEditor.replaceBlocks(
        sourceEditor.document,
        await parseMarkdown(sourceEditor, markdown),
      );
      let selectionFrom: number | null = null;
      let selectionTo: number | null = null;
      sourceEditor.prosemirrorView.state.doc.descendants((node, position) => {
        if (node.isText && node.text === "飞书机器人热点推送") {
          selectionFrom = position;
        }
        if (node.isText && node.text === "pnpm dev") {
          selectionTo = position + "pnpm".length;
        }
        return true;
      });
      expect(selectionFrom).not.toBeNull();
      expect(selectionTo).not.toBeNull();
      sourceEditor.prosemirrorView.dispatch(
        sourceEditor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            sourceEditor.prosemirrorView.state.doc,
            selectionFrom!,
            selectionTo!,
          ),
        ),
      );

      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      sourceEditor.prosemirrorView.dom.dispatchEvent(copyEvent);

      // 真实跨块拖选通常以代码块的 CodeMirror 节点作为 copy 事件目标。
      // 用同一个逻辑选区模拟该事件目标，确认不会被误判为“代码块内复制”。
      const copyRepairEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyRepairEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });
      const codeMirrorTarget = document.createElement("div");
      codeMirrorTarget.className = "cm-content";
      Object.defineProperty(copyRepairEvent, "target", {
        configurable: true,
        value: codeMirrorTarget,
      });
      copyMarkupSelectionAsPlainText(
        sourceEditor,
        copyRepairEvent as ClipboardEvent,
      );

      expect(clipboard.get("text/html")).toContain("<h1>");
      expect(clipboard.get("blocknote/html")).toBeTruthy();

      const pasteEvent = new Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: {
          getData: (type: string) => clipboard.get(type) ?? "",
          types: Array.from(clipboard.keys()),
        },
      });
      expect(
        pasteExternalHTMLTables(targetEditor, pasteEvent as ClipboardEvent),
      ).toBe(true);

      expect(targetEditor.document.map((block) => block.type)).toEqual(
        sourceEditor.document.map((block) => block.type),
      );
      expect(
        targetEditor.document.filter((block) => block.type === "table"),
      ).toHaveLength(1);
      expect(
        targetEditor.document.filter((block) => block.type === "codeBlock"),
      ).toHaveLength(2);
      expect(JSON.stringify(targetEditor.document)).toContain("CRON_SECRET");
      expect(JSON.stringify(targetEditor.document)).toContain("pnpm");
    } finally {
      sourceView.unmount();
      targetView.unmount();
    }
  });

  it("repairs cross-block copy when the event originates in CodeMirror", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal("ClipboardEvent", Event);
    const path = "C:/notes/codemirror-copy-event.md";
    const markdown = "# Title\n\nIntro\n\n```ts\nconst value = 1;\n```";
    setupSessionTab(path, { content: markdown, wordCount: markdown.length });
    const session = renderRealSession(path, false, markdown);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      let selectionFrom: number | null = null;
      let selectionTo: number | null = null;
      editor.prosemirrorView.state.doc.descendants((node, position) => {
        if (node.isText && node.text === "Title") selectionFrom = position;
        if (node.isText && node.text === "const value = 1;") {
          selectionTo = position + node.nodeSize;
        }
        return true;
      });
      expect(selectionFrom).not.toBeNull();
      expect(selectionTo).not.toBeNull();
      editor.prosemirrorView.dispatch(
        editor.prosemirrorView.state.tr.setSelection(
          TextSelection.create(
            editor.prosemirrorView.state.doc,
            selectionFrom!,
            selectionTo!,
          ),
        ),
      );

      const codeMirrorContent =
        editor.domElement!.querySelector<HTMLElement>(".cm-content");
      expect(codeMirrorContent).not.toBeNull();
      const clipboard = new Map<string, string>();
      const copyEvent = new Event("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          clearData: () => clipboard.clear(),
          setData: (type: string, value: string) => clipboard.set(type, value),
        },
      });

      codeMirrorContent!.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(clipboard.get("blocknote/html")).toContain("Title");
      expect(clipboard.get("text/html")).toContain("<h1>");
      expect(clipboard.get("text/plain")).toContain("const value = 1;");
    } finally {
      session.view.unmount();
    }
  });
});

describe("BlockNoteEditor persistent session runtime", () => {
  it("flushes an edit even when the initial baseline receives no animation frame", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const path = "C:/notes/hidden-initial-baseline.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const runtime = session.runtime.current!;
      fireEvent.keyDown(
        session.view.container.querySelector<HTMLElement>(
          ".editor-rich-scroll",
        )!,
        { key: "x" },
      );
      act(() => {
        runtime.editor.updateBlock(runtime.editor.document[0], {
          content: "Latest while hidden",
        });
      });
      const flush = runtime.serializePendingChange();
      await waitFor(() =>
        expect(session.callbacks.onMarkdownChange).toHaveBeenCalledWith(
          "# Latest while hidden",
        ),
      );
      await flush;
      expect(editorSaveCoordinator.getPendingContent(path)).toBe(
        "# Latest while hidden",
      );
    } finally {
      session.view.unmount();
      editorSaveCoordinator.cancel(path);
      editorCache.delete(path);
    }
  });

  it("keeps table source and pending saves bounded while typing around empty cells", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/table-empty-cell-input.md";
    setupSessionTab(path);
    const session = renderRealSession(path, false, "");

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      const editor = session.runtime.current!.editor;
      const scrollContainer = session.view.container.querySelector<HTMLElement>(
        ".editor-rich-scroll",
      )!;
      fireEvent.keyDown(scrollContainer, { key: "Enter" });
      act(() => {
        editor.replaceBlocks(editor.document, [
          {
            type: "table",
            content: {
              type: "tableContent",
              rows: [{ cells: [[], [], []] }, { cells: [[], [], []] }],
            },
          },
        ]);
      });
      await act(async () => {
        await session.runtime.current!.serializePendingChange();
      });
      const initialSource = editorSaveCoordinator.getPendingContent(path)!;
      expect(initialSource).toContain(
        "|            |            |            |",
      );
      session.callbacks.onMarkdownChange.mockClear();

      const inputs = [
        [0, 0, "a"],
        [0, 0, "at"],
        [0, 1, "i"],
        [0, 1, "in"],
        [0, 2, "o"],
        [0, 2, "on"],
        [1, 0, "d"],
        [1, 0, "点"],
        [1, 1, "m"],
        [1, 1, "面"],
        [1, 2, "s"],
        [1, 2, "时"],
        [1, 1, ""],
        [1, 1, "面"],
      ] as const;

      for (const [rowIndex, columnIndex, text] of inputs) {
        const table = editor.document[0];
        if (table.type !== "table") throw new Error("Expected table");
        const rows = table.content.rows.map((row, index) => ({
          ...row,
          cells: row.cells.map((cell, cellIndex) => {
            const tableCell = Array.isArray(cell)
              ? { type: "tableCell" as const, content: cell }
              : cell;
            return index === rowIndex && cellIndex === columnIndex
              ? {
                  ...tableCell,
                  content: text
                    ? [{ type: "text" as const, text, styles: {} }]
                    : [],
                }
              : tableCell;
          }),
        }));
        fireEvent.keyDown(scrollContainer, { key: text || "Backspace" });
        act(() => {
          editor.updateBlock(table, { content: { ...table.content, rows } });
        });
        await act(async () => {
          await session.runtime.current!.serializePendingChange();
        });

        const pending = editorSaveCoordinator.getPendingContent(path)!;
        expect(pending.length).toBeLessThan(initialSource.length + 20);
        expect(pending.split("\n")).toHaveLength(
          initialSource.split("\n").length,
        );
        expect(pending).not.toMatch(/[ \t]{13}/u);
      }

      const saved = editorSaveCoordinator.getPendingContent(path)!;
      expect(session.callbacks.onMarkdownChange).toHaveBeenCalledTimes(
        inputs.length,
      );
      expect(session.callbacks.onSerializationError).not.toHaveBeenCalledWith(
        expect.any(Error),
      );
      expect(saved).toContain("at");
      expect(saved).toContain("点");
      const reopened = await parseMarkdown(editor, saved);
      expect(reopened).toHaveLength(1);
      expect(reopened[0]).toMatchObject({
        type: "table",
        content: {
          rows: [
            {
              cells: [
                { content: [{ text: "at" }] },
                { content: [{ text: "in" }] },
                { content: [{ text: "on" }] },
              ],
            },
            {
              cells: [
                { content: [{ text: "点" }] },
                { content: [{ text: "面" }] },
                { content: [{ text: "时" }] },
              ],
            },
          ],
        },
      });
    } finally {
      session.view.unmount();
      editorSaveCoordinator.cancel(path);
      editorCache.delete(path);
    }
  });

  it("keeps newly inserted multiline rich paragraphs separated when reconciling the source", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/multiline-paragraph-reconcile.md";
    const expected = "测试1\n\n测试2";
    setupSessionTab(path, { content: "# Initial", wordCount: 9 });
    const session = renderRealSession(path, false, "# Initial");

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      session.callbacks.onMarkdownChange.mockClear();
      const editor = session.runtime.current!.editor;
      fireEvent.keyDown(
        session.view.container.querySelector<HTMLElement>(
          ".editor-rich-scroll",
        )!,
        { key: "x" },
      );
      act(() => {
        editor.replaceBlocks(editor.document, [
          { type: "paragraph", content: "测试1" },
          { type: "paragraph", content: "测试2" },
        ]);
      });
      await act(async () => {
        await session.runtime.current!.serializePendingChange({
          reconcileSource: true,
        });
      });

      expect(session.callbacks.onMarkdownChange).toHaveBeenCalledWith(expected);
    } finally {
      session.view.unmount();
    }
  });

  it("preserves line breaks inside a rich-text paragraph during Markdown serialization", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/multiline-paragraph.md";
    const source = "测试1\n测试2";
    const editedSource = "测试1更新\n测试2";
    setupSessionTab(path, { content: source, wordCount: source.length });
    const session = renderRealSession(path, false, source);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      const editor = session.runtime.current!.editor;
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      session.callbacks.onMarkdownChange.mockClear();
      fireEvent.keyDown(
        session.view.container.querySelector<HTMLElement>(
          ".editor-rich-scroll",
        )!,
        { key: "x" },
      );
      act(() => {
        editor.updateBlock(editor.document[0], {
          content: "测试1更新\n 测试2",
        });
      });
      await act(async () => {
        await session.runtime.current!.serializePendingChange();
      });

      expect(session.callbacks.onMarkdownChange).toHaveBeenCalledWith(
        editedSource,
      );
    } finally {
      session.view.unmount();
    }
  });

  it.each(["resolve", "reject"] as const)(
    "publishes the latest outline before a large serialization completes (%s)",
    async (outcome) => {
      setupMatchMedia();
      setupDomMeasurements();
      const path = "C:/notes/outline-save-overlap.md";
      const source = `# Initial\n\n${"x".repeat(50_000)}`;
      setupSessionTab(path, { content: source });
      const session = renderRealSession(path, false, source);
      try {
        await waitFor(() => expect(session.runtime.current).not.toBeNull());
        await waitFor(() =>
          expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
        );
        await act(async () => {
          await markdownMocks.serializeMarkdown.mock.results[0]?.value;
        });
        const pending = createDeferred<string>();
        markdownMocks.serializeMarkdown.mockImplementationOnce(
          () => pending.promise,
        );
        vi.useFakeTimers();
        const runtime = session.runtime.current!;
        const listener = vi.fn();
        const unsubscribe = runtime.subscribeDocument!(listener);
        const root = session.view.container.querySelector<HTMLElement>(
          ".editor-rich-scroll",
        )!;
        fireEvent.keyDown(root, { key: "a" });
        act(() => {
          runtime.editor.updateBlock(runtime.editor.document[0], {
            content: "Changed",
          });
        });
        const saving = runtime
          .serializePendingChange()
          .catch((error: unknown) => error);
        act(() => {
          runtime.editor.updateBlock(runtime.editor.document[0], {
            content: "Latest 中文",
          });
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(32);
        });
        expect(
          useEditorStore.getState().outlineHeadingsByPath[path]?.[0].text,
        ).toBe("Latest 中文");
        expect(listener).toHaveBeenCalledOnce();
        expect(session.callbacks.onMarkdownChange).not.toHaveBeenCalled();
        if (outcome === "resolve") pending.resolve("# Latest 中文\n");
        else pending.reject(new Error("Save failed"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10);
          await saving;
        });
        unsubscribe();
      } finally {
        vi.useRealTimers();
        session.view.unmount();
      }
    },
  );

  it("reuses parsed blocks across reload generations and does not eagerly export preview HTML", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/reopen-cache.md";
    setupSessionTab(path);
    const session = renderRealSession(path);
    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      expect(getMarkdownParserCacheVersion(1)).toBe(
        getMarkdownParserCacheVersion(9),
      );
      const runtime = session.runtime.current!;
      expect(
        runtime.previewCache.getBlockSnapshot(runtime.editor.document[0].id),
      ).toBeNull();
      const parse = vi.spyOn(runtime.editor, "tryParseMarkdownToBlocks");
      session.view.rerender(
        createElement(BlockNoteEditor, {
          content: "# Initial",
          controller: session.controller,
          surface: session.surface,
          reloadKey: 9,
        }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(parse).not.toHaveBeenCalled();
      expect(runtime.editor.document[0].type).toBe("heading");
    } finally {
      session.view.unmount();
    }
  });

  it("serializes a large document as soon as its quiet period ends", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/large-auto-save.md";
    const source = `# ${"x".repeat(LARGE_DOCUMENT_CHAR_LIMIT - 2)}`;
    setupSessionTab(path, { content: source, wordCount: source.length });
    const session = renderRealSession(path, false, source);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      markdownMocks.serializeMarkdown.mockClear();

      const requestIdleCallback = vi.fn(
        (_callback: IdleRequestCallback, _options?: IdleRequestOptions) => 1,
      );
      vi.stubGlobal("requestIdleCallback", requestIdleCallback);
      vi.stubGlobal("cancelIdleCallback", vi.fn());
      vi.useFakeTimers();
      const runtime = session.runtime.current!;
      const scrollContainer = session.view.container.querySelector<HTMLElement>(
        ".editor-rich-scroll",
      )!;

      fireEvent.keyDown(scrollContainer, { key: "x" });
      act(() => {
        runtime.editor.updateBlock(runtime.editor.document[0], {
          content: "x".repeat(LARGE_DOCUMENT_CHAR_LIMIT),
        });
      });
      const immediateIdleRequests = requestIdleCallback.mock.calls.length;

      act(() => {
        vi.advanceTimersByTime(
          LARGE_DOCUMENT_SERIALIZATION_QUIET_PERIOD_MS - 1,
        );
      });
      expect(requestIdleCallback).toHaveBeenCalledTimes(immediateIdleRequests);
      expect(markdownMocks.serializeMarkdown).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(1));
      expect(requestIdleCallback).toHaveBeenCalledTimes(immediateIdleRequests);
      expect(markdownMocks.serializeMarkdown).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      session.view.unmount();
    }
  });

  it("does not serialize immediately when a large rich paste replaces an empty tab", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/large-paste.md";
    setupSessionTab(path, { content: "", wordCount: 0 });
    const session = renderRealSession(path, false, "");

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      markdownMocks.serializeMarkdown.mockClear();

      vi.useFakeTimers();
      const longTitle = "x".repeat(LARGE_DOCUMENT_CHAR_LIMIT);
      const runtime = session.runtime.current!;
      fireEvent.keyDown(
        session.view.container.querySelector<HTMLElement>(
          ".editor-rich-scroll",
        )!,
        { key: "x" },
      );
      act(() => {
        // 模拟粘贴完成后的文档替换，验证调度依据新文档长度而不是旧源码快照。
        runtime.editor.replaceBlocks(runtime.editor.document, [
          { type: "heading", props: { level: 1 }, content: longTitle },
        ]);
      });

      expect(markdownMocks.serializeMarkdown).not.toHaveBeenCalled();
      act(() =>
        vi.advanceTimersByTime(
          LARGE_DOCUMENT_SERIALIZATION_QUIET_PERIOD_MS - 1,
        ),
      );
      expect(markdownMocks.serializeMarkdown).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(1));
      expect(markdownMocks.serializeMarkdown).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      session.view.unmount();
    }
  });

  it("keeps a large-document save pending when the window hides before serialization", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/large-hidden-auto-save.md";
    const source = `# ${"x".repeat(LARGE_DOCUMENT_CHAR_LIMIT - 2)}`;
    setupSessionTab(path, { content: source, wordCount: source.length });
    const session = renderRealSession(path, false, source);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      markdownMocks.serializeMarkdown.mockClear();
      session.callbacks.onDocumentChange.mockClear();
      markdownMocks.serializeMarkdown.mockResolvedValue(
        "# Latest while hidden",
      );

      vi.useFakeTimers();
      const runtime = session.runtime.current!;
      const scrollContainer = session.view.container.querySelector<HTMLElement>(
        ".editor-rich-scroll",
      )!;

      fireEvent.keyDown(scrollContainer, { key: "x" });
      act(() => {
        runtime.editor.updateBlock(runtime.editor.document[0], {
          content: "x".repeat(LARGE_DOCUMENT_CHAR_LIMIT),
        });
      });
      expect(session.callbacks.onDocumentChange).toHaveBeenCalledOnce();
      expect(markdownMocks.serializeMarkdown).not.toHaveBeenCalled();
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

      await act(async () => {
        vi.advanceTimersByTime(LARGE_DOCUMENT_SERIALIZATION_QUIET_PERIOD_MS);
        await Promise.resolve();
        vi.advanceTimersByTime(0);
        await Promise.resolve();
      });

      expect(editorSaveCoordinator.getPendingContent(path)).toBe(
        "# Latest while hidden",
      );
    } finally {
      editorSaveCoordinator.cancel(path);
      vi.useRealTimers();
      session.view.unmount();
    }
  });

  it("serializes a pending large-document change immediately when explicitly flushed", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/large-explicit-save.md";
    const source = `# ${"x".repeat(LARGE_DOCUMENT_CHAR_LIMIT - 2)}`;
    setupSessionTab(path, { content: source, wordCount: source.length });
    const session = renderRealSession(path, false, source);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      markdownMocks.serializeMarkdown.mockClear();
      markdownMocks.serializeMarkdown.mockResolvedValue("# Saved");

      const requestIdleCallback = vi.fn(
        (_callback: IdleRequestCallback, _options?: IdleRequestOptions) => 1,
      );
      vi.stubGlobal("requestIdleCallback", requestIdleCallback);
      vi.stubGlobal("cancelIdleCallback", vi.fn());
      vi.useFakeTimers();
      const runtime = session.runtime.current!;
      const scrollContainer = session.view.container.querySelector<HTMLElement>(
        ".editor-rich-scroll",
      )!;

      fireEvent.keyDown(scrollContainer, { key: "x" });
      act(() => {
        runtime.editor.updateBlock(runtime.editor.document[0], {
          content: "x".repeat(LARGE_DOCUMENT_CHAR_LIMIT),
        });
      });
      const immediateIdleRequests = requestIdleCallback.mock.calls.length;

      let flushPromise!: Promise<void>;
      act(() => {
        flushPromise = runtime.serializePendingChange();
      });

      expect(requestIdleCallback).toHaveBeenCalledTimes(immediateIdleRequests);
      expect(markdownMocks.serializeMarkdown).toHaveBeenCalledOnce();
      vi.useRealTimers();
      await act(async () => {
        await flushPromise;
      });
    } finally {
      vi.useRealTimers();
      session.view.unmount();
    }
  });

  it("reports unchanged Markdown only when the reverted rich edit is still current", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/undo-before-save.md";
    setupSessionTab(path);
    const session = renderRealSession(path);
    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      const baseline =
        await markdownMocks.serializeMarkdown.mock.results[0].value;
      const runtime = session.runtime.current!;
      const edit = (text: string) => {
        runtime.markUserIntent();
        act(() => {
          runtime.editor.updateBlock(runtime.editor.document[0], {
            content: text,
          });
        });
      };
      edit("Changed");
      edit("Initial");
      const previous = createDeferred<string>();
      markdownMocks.serializeMarkdown.mockImplementationOnce(
        () => previous.promise,
      );
      const flushing = runtime.serializePendingChange();
      edit("Newer");
      previous.resolve(baseline);
      await act(async () => flushing);
      expect(session.callbacks.onMarkdownUnchanged).not.toHaveBeenCalled();
      expect(runtime.hasPendingDocumentChange?.()).toBe(true);

      edit("Initial");
      await act(async () => runtime.serializePendingChange());
      expect(session.callbacks.onMarkdownUnchanged).toHaveBeenCalledWith(
        "# Initial",
      );
      expect(session.callbacks.onMarkdownChange).not.toHaveBeenCalled();
      expect(editorSaveCoordinator.hasPending(path)).toBe(false);
    } finally {
      editorSaveCoordinator.cancel(path);
      session.view.unmount();
    }
  });

  it("reports a serialization failure and retries the pending revision", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/serialization-retry.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      markdownMocks.serializeMarkdown.mockClear();
      session.callbacks.onSerializationError.mockClear();
      session.callbacks.onMarkdownChange.mockClear();
      markdownMocks.serializeMarkdown
        .mockRejectedValueOnce(new Error("serialize failed"))
        .mockResolvedValueOnce("# Recovered");

      const runtime = session.runtime.current!;
      const scrollContainer = session.view.container.querySelector<HTMLElement>(
        ".editor-rich-scroll",
      )!;
      fireEvent.keyDown(scrollContainer, { key: "x" });
      act(() => {
        runtime.editor.updateBlock(runtime.editor.document[0], {
          content: "changed",
        });
      });

      let serializationError: unknown;
      await act(async () => {
        try {
          await runtime.serializePendingChange();
        } catch (error) {
          serializationError = error;
        }
      });
      expect(serializationError).toEqual(new Error("serialize failed"));
      expect(session.callbacks.onSerializationError).toHaveBeenLastCalledWith(
        "富文本序列化失败：serialize failed",
      );
      expect(session.callbacks.onMarkdownChange).not.toHaveBeenCalled();

      await act(async () => {
        await runtime.serializePendingChange();
      });
      expect(session.callbacks.onMarkdownChange).toHaveBeenCalledWith(
        "# Recovered",
      );
      expect(session.callbacks.onSerializationError).toHaveBeenLastCalledWith(
        null,
      );
      expect(editorSaveCoordinator.getPendingContent(path)).toBe("# Recovered");
    } finally {
      editorSaveCoordinator.cancel(path);
      session.view.unmount();
    }
  });

  it("keeps inserted list parents and children separated in markdown", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/list-structure.md";
    const source = [
      "## 执行相关API",
      "* `invoke()`",
      "  * 同步执行完整工作流",
      "  * 从 `START` 一直执行到 `END`，最后一次性返回最终状态",
      "* `stream()`",
      "  * 同步流式执行",
    ].join("\n");
    const expected = [
      "## 执行相关API",
      "* `invoke()`",
      "  * 同步执行完整工作流",
      "  * 从 `START` 一直执行到 `END`，最后一次性返回最终状态",
      "* ainvoke()",
      "  * 异步执行完整工作流。",
      "  * 适合异步数据库操作、异步模型调用、并发请求、调用接口",
      "* `stream()`",
      "  * 同步流式执行",
    ].join("\n");
    setupSessionTab(path, { content: source });
    const session = renderRealSession(path, false, source);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });
      markdownMocks.serializeMarkdown.mockClear();
      session.callbacks.onMarkdownChange.mockClear();

      const editor = session.runtime.current!.editor;
      const invokeBlock = editor.document[1];
      const scrollContainer = session.view.container.querySelector<HTMLElement>(
        ".editor-rich-scroll",
      )!;
      fireEvent.keyDown(scrollContainer, {
        altKey: false,
        ctrlKey: false,
        key: "Enter",
        metaKey: false,
      });
      act(() => {
        editor.insertBlocks(
          [
            {
              type: "bulletListItem",
              content: "ainvoke()",
              children: [
                {
                  type: "bulletListItem",
                  content: "异步执行完整工作流。",
                },
                {
                  type: "bulletListItem",
                  content:
                    "适合异步数据库操作、异步模型调用、并发请求、调用接口",
                },
              ],
            },
          ],
          invokeBlock,
          "after",
        );
      });
      await act(async () => {
        await session.runtime.current!.serializePendingChange();
      });

      expect(session.callbacks.onMarkdownChange).toHaveBeenLastCalledWith(
        expected,
      );
    } finally {
      session.view.unmount();
    }
  });

  it("drains a newer edit when an explicit flush overlaps serialization", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/overlapping-list-flush.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });

      const deferred = createDeferred<string>();
      markdownMocks.serializeMarkdown.mockClear();
      markdownMocks.serializeMarkdown
        .mockImplementationOnce(() => deferred.promise)
        .mockResolvedValueOnce("# Latest");
      session.callbacks.onMarkdownChange.mockClear();
      const cacheBlocks = vi.spyOn(editorCache, "setBlocks");
      const runtime = session.runtime.current!;
      const scrollContainer = session.view.container.querySelector<HTMLElement>(
        ".editor-rich-scroll",
      )!;

      fireEvent.keyDown(scrollContainer, { key: "Enter" });
      act(() => {
        runtime.editor.updateBlock(runtime.editor.document[0], {
          content: "Transient empty list state",
        });
      });
      const staleSerialization = runtime.serializePendingChange();
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalledTimes(1),
      );

      fireEvent.keyDown(scrollContainer, { key: "Enter" });
      act(() => {
        runtime.editor.updateBlock(runtime.editor.document[0], {
          content: "Latest",
        });
      });
      const explicitFlush = runtime.serializePendingChange();

      deferred.resolve("# Transient empty list state");
      await act(async () => {
        await Promise.all([staleSerialization, explicitFlush]);
      });

      expect(markdownMocks.serializeMarkdown).toHaveBeenCalledTimes(2);
      expect(session.callbacks.onMarkdownChange).toHaveBeenLastCalledWith(
        "# Latest",
      );
      expect(JSON.stringify(cacheBlocks.mock.calls.at(-2)?.[2])).toContain(
        "Transient empty list state",
      );
      expect(JSON.stringify(cacheBlocks.mock.calls.at(-1)?.[2])).toContain(
        "Latest",
      );
    } finally {
      session.view.unmount();
    }
  });

  it("discards an in-flight rich serialization when source mode takes ownership", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/source-takeover.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
      );
      await act(async () => {
        await markdownMocks.serializeMarkdown.mock.results[0]?.value;
      });

      const deferred = createDeferred<string>();
      markdownMocks.serializeMarkdown.mockClear();
      markdownMocks.serializeMarkdown.mockImplementationOnce(
        () => deferred.promise,
      );
      session.callbacks.onMarkdownChange.mockClear();
      const runtime = session.runtime.current!;
      const scrollContainer = session.view.container.querySelector<HTMLElement>(
        ".editor-rich-scroll",
      )!;

      fireEvent.keyDown(scrollContainer, { key: "x" });
      act(() => {
        runtime.editor.updateBlock(runtime.editor.document[0], {
          content: "Stale rich change",
        });
      });
      const pendingSerialization = runtime.serializePendingChange();
      await waitFor(() =>
        expect(markdownMocks.serializeMarkdown).toHaveBeenCalledOnce(),
      );

      act(() => runtime.discardPendingChange?.());
      deferred.resolve("# Stale rich change");
      await act(async () => pendingSerialization);

      expect(session.callbacks.onMarkdownChange).not.toHaveBeenCalled();
    } finally {
      session.view.unmount();
    }
  });

  it("applies reduced opacity to rich content without dimming the panel surface", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/opaque-surface.md");
    const appearance = useEditorStore.getState().appearance;
    useEditorStore.setState({
      appearance: { ...appearance, opacity: 60 },
    });
    const session = renderRealSession("C:/notes/opaque-surface.md");

    try {
      await waitFor(() => expect(session.runtime.current).not.toBeNull());
      expect(
        session.view.container.querySelector<HTMLElement>(".editor-rich-scroll")
          ?.style.opacity,
      ).toBe("0.6");
      expect(session.surface.style.opacity).toBe("");
      expect(session.surface.dataset.richSurfaceOpacity).toBeUndefined();
    } finally {
      useEditorStore.setState({ appearance });
      session.view.unmount();
    }
  });

  it("does not create a core editor for a render that never commits", () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/discarded.md");
    const createEditor = vi.spyOn(CoreEditorFactory, "create");
    const session = createRealSession("C:/notes/discarded.md");

    try {
      renderToString(session.editor);
    } catch {
      // 当前实现会在 SSR 深入 BlockNote 子树后失败；本用例只观察 commit 前是否构造 core editor。
    }

    expect(createEditor).not.toHaveBeenCalled();
    expect(session.runtime.current).toBeNull();
  });

  it("uses normalized path identity for runtime state and a real preview cache", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:\\notes\\shared.md", {
      isDirty: true,
      loadStatus: "loading",
      saveStatus: "saving",
    });
    const seed = vi.spyOn(RichPreviewCache.prototype, "seed");
    const handleTransaction = vi.spyOn(
      RichPreviewCache.prototype,
      "handleTransaction",
    );
    const session = renderRealSession("C:/notes/shared.md");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;

    expect(runtime.isDirty()).toBe(true);
    expect(runtime.isSaving()).toBe(true);
    expect(runtime.isReloading()).toBe(true);
    expect(seed).toHaveBeenCalledTimes(1);
    expect(runtime.previewCache).toBeInstanceOf(RichPreviewCache);

    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    );
    expect(scrollContainer).not.toBeNull();
    scrollContainer!.scrollTop = 84;
    expect(runtime.readViewState().scrollTop).toBe(84);
    runtime.restoreViewState({
      topBlockId: null,
      topBlockOffset: 0,
      topCodeLine: null,
      topCodeLineOffset: 0,
      topBlockRatio: null,
      width: 0,
      scrollTop: 21,
      selection: null,
    });
    expect(scrollContainer!.scrollTop).toBe(21);

    const transactionCount = handleTransaction.mock.calls.length;
    editorPerformanceMocks.measure.mockClear();
    act(() => {
      runtime.editor.updateBlock(runtime.editor.document[0], {
        content: "Changed once",
      });
    });
    expect(handleTransaction).toHaveBeenCalledTimes(transactionCount + 1);
    expect(editorPerformanceMocks.measure).toHaveBeenCalledWith(
      "editor:preview-transaction",
      expect.any(Function),
    );

    vi.stubEnv("DEV", false);
    editorPerformanceMocks.measure.mockClear();
    const productionTransactionCount = handleTransaction.mock.calls.length;
    act(() => {
      runtime.editor.updateBlock(runtime.editor.document[0], {
        content: "Production direct change",
      });
    });
    expect(handleTransaction).toHaveBeenCalledTimes(
      productionTransactionCount + 1,
    );
    expect(editorPerformanceMocks.measure).not.toHaveBeenCalled();

    const initialRuntime = session.runtime.current;
    const initialEditor = runtime.editor;
    session.view.rerender(
      createElement(BlockNoteEditor, {
        content: "# Reloaded",
        controller: session.controller,
        reloadKey: 1,
        surface: session.surface,
      }),
    );
    await waitFor(() =>
      expect(JSON.stringify(initialEditor.document)).toContain("Reloaded"),
    );
    expect(session.runtime.current).toBe(initialRuntime);
    expect(session.runtime.current?.editor).toBe(initialEditor);

    session.view.unmount();
  });

  it("cancels a previous pane outline scroll when restoring view state", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/outline-pane-switch.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const blockId = runtime.editor.document[0].id;
    const target = runtime.editor.domElement!.querySelector<HTMLElement>(
      `[data-id="${blockId}"]`,
    )!;
    const scheduledFrames: FrameRequestCallback[] = [];
    vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        scheduledFrames.push(callback);
        return scheduledFrames.length;
      }),
    );
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      top: 0,
    });
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      top: 120,
    });

    expect(runtime.scrollToBlock(blockId)).toBe(true);
    expect(scrollContainer.scrollTop).toBeGreaterThan(0);
    runtime.restoreViewState({
      topBlockId: null,
      topBlockOffset: 0,
      topCodeLine: null,
      topCodeLineOffset: 0,
      topBlockRatio: null,
      width: 0,
      scrollTop: 21,
      selection: null,
    });
    act(() => {
      for (const callback of scheduledFrames.splice(0)) callback(0);
    });

    expect(scrollContainer.scrollTop).toBe(21);
    session.view.unmount();
  });

  it("keeps the clicked outline heading active during programmatic scrolling", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/outline-programmatic-scroll.md";
    const content = "# First\nIntro\n## Second\nDetails";
    setupSessionTab(path, { content });
    const session = renderRealSession(path, false, content);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const [firstHeading, , secondHeading] = runtime.editor.document;
    const firstHeadingElement =
      runtime.editor.domElement!.querySelector<HTMLElement>(
        `[data-id="${firstHeading.id}"]`,
      )!;
    const scheduledFrames: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        scheduledFrames.push(callback);
        return scheduledFrames.length;
      }),
    );
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      bottom: 500,
      height: 400,
      right: 400,
      top: 100,
      width: 400,
    });
    vi.spyOn(
      runtime.editor.domElement!,
      "getBoundingClientRect",
    ).mockReturnValue({
      ...createRect(),
      bottom: 900,
      height: 800,
      right: 400,
      top: 100,
      width: 400,
    });
    vi.spyOn(firstHeadingElement, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      bottom: 140,
      height: 40,
      top: 100,
      width: 400,
    });
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => firstHeadingElement,
    });

    useEditorStore
      .getState()
      .setActiveHeadingIdForPane("group-session:tab-session", secondHeading.id);

    const performanceNow = vi.spyOn(performance, "now").mockReturnValue(1000);
    expect(runtime.scrollToBlock(secondHeading.id)).toBe(true);
    performanceNow.mockReturnValue(2000);
    fireEvent.scroll(scrollContainer);
    act(() => scheduledFrames.shift()?.(16));

    expect(
      useEditorStore.getState().activeHeadingIdByPane[
        "group-session:tab-session"
      ],
    ).toBe(secondHeading.id);
    session.view.unmount();
  });

  it("does not persist a programmatic pane scroll restoration as user scroll", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/programmatic-pane-scroll.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const patch = vi.spyOn(richPaneViewStateRegistry, "patch");

    runtime.restoreViewState({
      topBlockId: null,
      topBlockOffset: 0,
      topCodeLine: null,
      topCodeLineOffset: 0,
      topBlockRatio: null,
      width: 0,
      scrollTop: 240,
      selection: null,
    });
    fireEvent.scroll(scrollContainer);

    expect(patch).not.toHaveBeenCalled();
    session.view.unmount();
  });

  it("does not capture an intermediate scroll position during rapid pane restoration", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/rapid-pane-scroll.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const captureVisualSnapshot = vi.spyOn(
      runtime.previewCache,
      "captureVisualSnapshot",
    );

    runtime.restoreViewState({
      topBlockId: null,
      topBlockOffset: 0,
      topCodeLine: null,
      topCodeLineOffset: 0,
      topBlockRatio: null,
      width: 0,
      scrollTop: 720,
      selection: null,
    });
    scrollContainer.scrollTop = 940;

    expect(runtime.readViewState().scrollTop).toBe(720);
    runtime.captureVisualSnapshot?.();
    expect(captureVisualSnapshot).not.toHaveBeenCalled();
    fireEvent.wheel(scrollContainer);
    expect(runtime.readViewState().scrollTop).toBe(940);
    runtime.captureVisualSnapshot?.();
    expect(captureVisualSnapshot).toHaveBeenCalledOnce();
    session.view.unmount();
  });

  it("cancels stale pane scroll correction before focusing from a preview", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/preview-pane-focus.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const blockId = runtime.editor.document[0].id;
    const target = runtime.editor.domElement!.querySelector<HTMLElement>(
      `[data-id="${blockId}"]`,
    )!;
    const scheduledFrames: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        scheduledFrames.push(callback);
        return scheduledFrames.length;
      }),
    );
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      top: 0,
    });
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      top: 120,
    });

    runtime.restoreViewState({
      topCodeLine: null,
      topCodeLineOffset: 0,
      topBlockRatio: null,
      width: 0,
      scrollTop: 240,
      selection: null,
      topBlockId: blockId,
      topBlockOffset: 20,
    });
    runtime.focusAt(null);
    scrollContainer.scrollTop = 360;
    act(() => {
      for (const callback of scheduledFrames.splice(0)) callback(0);
    });

    expect(scrollContainer.scrollTop).toBe(360);
    session.view.unmount();
  });

  it("preserves the live editor scroll position during a floating-editor reload", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/floating-editor-reload.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    scrollContainer.scrollTop = 360;
    requestEditorViewportPreservation(path);

    session.view.rerender(
      createElement(BlockNoteEditor, {
        content: "# Updated from floating editor",
        controller: session.controller,
        reloadKey: 1,
        surface: session.surface,
      }),
    );

    await waitFor(() => {
      expect(session.runtime.current?.editor.document[0].content).toEqual([
        expect.objectContaining({ text: "Updated from floating editor" }),
      ]);
      expect(scrollContainer.scrollTop).toBe(360);
    });
    session.view.unmount();
  });

  it("reads viewport anchors from BlockNote block wrappers, not nested data ids", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/block-wrapper-anchor.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;
    const blockId = runtime.editor.document[0].id;
    const block = runtime.editor.domElement!.querySelector<HTMLElement>(
      `[data-node-type="blockOuter"][data-id="${blockId}"]`,
    )!;
    const nestedDataId = document.createElement("span");
    nestedDataId.dataset.id = "suggestion-mark-id";
    block.append(nestedDataId);
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      bottom: 500,
      left: 0,
      right: 400,
      top: 100,
      width: 400,
    });
    vi.spyOn(
      runtime.editor.domElement!,
      "getBoundingClientRect",
    ).mockReturnValue({
      ...createRect(),
      bottom: 500,
      left: 20,
      right: 400,
      top: 40,
    });
    vi.spyOn(block, "getBoundingClientRect").mockReturnValue({
      ...createRect(),
      bottom: 160,
      top: 80,
    });
    const originalElementFromPoint = Object.getOwnPropertyDescriptor(
      document,
      "elementFromPoint",
    );
    const elementFromPoint = vi.fn(() => nestedDataId);
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: elementFromPoint,
    });
    const queryAll = vi.spyOn(runtime.editor.domElement!, "querySelectorAll");
    queryAll.mockClear();

    let viewState: ReturnType<RichBlockNoteRuntime["readViewState"]>;
    try {
      viewState = runtime.readViewState();
    } finally {
      if (originalElementFromPoint) {
        Object.defineProperty(
          document,
          "elementFromPoint",
          originalElementFromPoint,
        );
      } else {
        Reflect.deleteProperty(document, "elementFromPoint");
      }
    }
    expect(elementFromPoint).toHaveBeenCalledWith(210, 124);
    expect(queryAll).not.toHaveBeenCalled();
    expect(viewState).toMatchObject({
      topBlockId: blockId,
      topBlockOffset: 20,
    });
    session.view.unmount();
  });

  it("does not inherit another pane selection when target selection is empty", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/empty-pane-selection.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;
    const firstBlock = runtime.editor.document[0];
    const secondBlock = runtime.editor.insertBlocks(
      [{ type: "paragraph", content: "Second pane selection" }],
      firstBlock,
      "after",
    )[0];
    runtime.editor.setTextCursorPosition(secondBlock, "start");

    runtime.restoreViewState({
      topBlockId: null,
      topBlockOffset: 0,
      topCodeLine: null,
      topCodeLineOffset: 0,
      topBlockRatio: null,
      width: 0,
      scrollTop: 0,
      selection: null,
    });

    expect(runtime.editor.getTextCursorPosition().block.id).toBe(firstBlock.id);
    session.view.unmount();
  });

  it("coalesces live scroll bursts and flushes on blur and runtime destruction", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/scroll-idle.md";
    setupSessionTab(path);
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const runtime = session.runtime.current!;
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const setTabScrollTop = vi.spyOn(
      useEditorStore.getState(),
      "setTabScrollTop",
    );
    vi.useFakeTimers();

    fireEvent.wheel(scrollContainer);
    for (const scrollTop of [20, 60, 140]) {
      scrollContainer.scrollTop = scrollTop;
      fireEvent.scroll(scrollContainer);
    }

    expect(
      richPaneViewStateRegistry.read("group-session:tab-session").scrollTop,
    ).toBe(140);
    expect(setTabScrollTop).not.toHaveBeenCalled();

    surfaceAsAnotherPane(session.surface);
    scrollContainer.scrollTop = 180;
    fireEvent.scroll(scrollContainer);
    expect(
      richPaneViewStateRegistry.read("group-session:tab-session").scrollTop,
    ).toBe(140);
    session.surface.dataset.activePaneKey = "group-session:tab-session";

    act(() => vi.advanceTimersByTime(149));
    expect(setTabScrollTop).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(setTabScrollTop).toHaveBeenCalledTimes(1);
    expect(setTabScrollTop).toHaveBeenLastCalledWith(
      "group-session",
      "tab-session",
      140,
    );

    fireEvent.wheel(scrollContainer);
    scrollContainer.scrollTop = 220;
    fireEvent.scroll(scrollContainer);
    fireEvent.blur(scrollContainer);
    expect(setTabScrollTop).toHaveBeenCalledTimes(2);
    expect(setTabScrollTop).toHaveBeenLastCalledWith(
      "group-session",
      "tab-session",
      220,
    );

    fireEvent.wheel(scrollContainer);
    scrollContainer.scrollTop = 360;
    fireEvent.scroll(scrollContainer);
    runtime.destroy();
    expect(setTabScrollTop).toHaveBeenCalledTimes(3);
    expect(setTabScrollTop).toHaveBeenLastCalledWith(
      "group-session",
      "tab-session",
      360,
    );
    act(() => vi.runOnlyPendingTimers());
    expect(setTabScrollTop).toHaveBeenCalledTimes(3);

    vi.useRealTimers();
    session.view.unmount();
  });

  it("activates the outline at the quarter-viewport line and rejects a stale pane owner", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/outline-scroll-spy.md";
    const content = "# First\nIntro\n## Second\nDetails";
    setupSessionTab(path, { content });
    const session = renderRealSession(path, false, content);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    await waitFor(() =>
      expect(
        useEditorStore.getState().outlineHeadingsByPath[path],
      ).toHaveLength(2),
    );
    const runtime = session.runtime.current!;
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const [firstHeading, intro, secondHeading, details] =
      runtime.editor.document;
    const introElement = runtime.editor.domElement!.querySelector<HTMLElement>(
      `[data-id="${intro.id}"]`,
    )!;
    const detailsElement =
      runtime.editor.domElement!.querySelector<HTMLElement>(
        `[data-id="${details.id}"]`,
      )!;
    const editorBounds = {
      ...createRect(),
      bottom: 500,
      height: 400,
      right: 400,
      top: 100,
      width: 400,
    };
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue(
      editorBounds,
    );
    vi.spyOn(
      runtime.editor.domElement!,
      "getBoundingClientRect",
    ).mockReturnValue(editorBounds);
    const scheduledFrames: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        scheduledFrames.push(callback);
        return scheduledFrames.length;
      }),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const originalElementFromPoint = Object.getOwnPropertyDescriptor(
      document,
      "elementFromPoint",
    );
    const elementFromPoint = vi.fn((_x: number, y: number) =>
      y >= 200 ? detailsElement : introElement,
    );
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: elementFromPoint,
    });
    useEditorStore.setState({
      activeHeadingIdByPane: {
        "group-other:tab-other": firstHeading.id,
        "group-session:tab-session": firstHeading.id,
      },
    });

    try {
      scrollContainer.scrollTop = 120;
      fireEvent.scroll(scrollContainer);
      scrollContainer.scrollTop = 240;
      fireEvent.scroll(scrollContainer);
      expect(scheduledFrames).toHaveLength(1);

      surfaceAsAnotherPane(session.surface);
      act(() => scheduledFrames.shift()?.(16));
      expect(
        useEditorStore.getState().activeHeadingIdByPane[
          "group-session:tab-session"
        ],
      ).toBe(firstHeading.id);

      session.surface.dataset.activePaneKey = "group-session:tab-session";
      fireEvent.scroll(scrollContainer);
      act(() => scheduledFrames.shift()?.(32));
      expect(elementFromPoint).toHaveBeenCalledWith(200, 200);
      expect(useEditorStore.getState().activeHeadingIdByPane).toMatchObject({
        "group-other:tab-other": firstHeading.id,
        "group-session:tab-session": secondHeading.id,
      });
    } finally {
      if (originalElementFromPoint) {
        Object.defineProperty(
          document,
          "elementFromPoint",
          originalElementFromPoint,
        );
      } else {
        Reflect.deleteProperty(document, "elementFromPoint");
      }
    }

    session.view.unmount();
  });

  it("flushes the owning pane on tab switch and unmount boundaries", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/scroll-boundary.md";
    setupSessionTab(path);
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: [
          ...group.tabs,
          { ...group.tabs[0], id: "tab-next", scrollTop: 0 },
        ],
      })),
    }));
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const setTabScrollTop = vi.spyOn(
      useEditorStore.getState(),
      "setTabScrollTop",
    );
    vi.useFakeTimers();

    fireEvent.wheel(scrollContainer);
    scrollContainer.scrollTop = 180;
    fireEvent.scroll(scrollContainer);
    act(() => {
      useEditorStore.getState().setActiveTab("group-session", "tab-next");
    });
    expect(setTabScrollTop).toHaveBeenCalledTimes(1);
    expect(setTabScrollTop).toHaveBeenLastCalledWith(
      "group-session",
      "tab-session",
      180,
    );

    act(() => {
      useEditorStore.getState().setActiveTab("group-session", "tab-session");
    });
    fireEvent.wheel(scrollContainer);
    scrollContainer.scrollTop = 280;
    fireEvent.scroll(scrollContainer);
    session.view.unmount();
    expect(setTabScrollTop).toHaveBeenCalledTimes(2);
    expect(setTabScrollTop).toHaveBeenLastCalledWith(
      "group-session",
      "tab-session",
      280,
    );
    act(() => vi.runOnlyPendingTimers());
    expect(setTabScrollTop).toHaveBeenCalledTimes(2);
  });

  it("flushes a closed pane without writing into its replacement tab", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/scroll-close.md";
    setupSessionTab(path);
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) => ({
        ...group,
        tabs: [
          ...group.tabs,
          { ...group.tabs[0], id: "tab-next", scrollTop: 0 },
        ],
      })),
    }));
    const session = renderRealSession(path);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const setTabScrollTop = vi.spyOn(
      useEditorStore.getState(),
      "setTabScrollTop",
    );
    vi.useFakeTimers();

    fireEvent.wheel(scrollContainer);
    scrollContainer.scrollTop = 410;
    fireEvent.scroll(scrollContainer);
    act(() => {
      useEditorStore.getState().removeTab("group-session", "tab-session");
    });
    act(() => vi.advanceTimersByTime(150));

    expect(setTabScrollTop).toHaveBeenCalledTimes(1);
    expect(setTabScrollTop).toHaveBeenCalledWith(
      "group-session",
      "tab-session",
      410,
    );
    expect(
      useEditorStore
        .getState()
        .panelGroups[0].tabs.find((tab) => tab.id === "tab-next")?.scrollTop,
    ).toBe(0);
    session.view.unmount();
  });

  it("does not destroy the owned editor during StrictMode rehearsal", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/strict.md");
    const createEditor = vi.spyOn(CoreEditorFactory, "create");
    const handleTransaction = vi.spyOn(
      RichPreviewCache.prototype,
      "handleTransaction",
    );
    const session = renderRealSession("C:/notes/strict.md", true);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    expect(createEditor).toHaveBeenCalledTimes(1);
    const runtime = session.runtime.current!;
    // oxlint-disable-next-line eslint/no-underscore-dangle
    const destroy = vi.spyOn(runtime.editor._tiptapEditor, "destroy");

    expect(runtime.editor.document[0]).toBeDefined();
    expect(destroy).not.toHaveBeenCalled();
    session.view.unmount();

    await waitFor(() => expect(destroy).toHaveBeenCalledTimes(1));
    // oxlint-disable-next-line eslint/no-underscore-dangle
    expect(runtime.editor._tiptapEditor.isDestroyed).toBe(true);
    expect(session.runtime.current).toBeNull();

    const transactionCalls = handleTransaction.mock.calls.length;
    // oxlint-disable-next-line eslint/no-underscore-dangle
    const tiptapEditor = runtime.editor._tiptapEditor;
    tiptapEditor.emit("transaction", {
      editor: tiptapEditor,
      transaction: tiptapEditor.state.tr,
      appendedTransactions: [],
    });
    expect(handleTransaction).toHaveBeenCalledTimes(transactionCalls);

    setupSessionTab("C:/notes/strict.md");
    const remounted = renderRealSession("C:/notes/strict.md", true);
    await waitFor(() => expect(remounted.runtime.current).not.toBeNull());
    expect(createEditor).toHaveBeenCalledTimes(2);
    expect(remounted.runtime.current?.editor).not.toBe(runtime.editor);
    // oxlint-disable eslint/no-underscore-dangle
    const remountedTiptapEditor =
      remounted.runtime.current!.editor._tiptapEditor;
    // oxlint-enable eslint/no-underscore-dangle
    const remountedDestroy = vi.spyOn(remountedTiptapEditor, "destroy");
    remounted.view.unmount();
    await waitFor(() => expect(remountedDestroy).toHaveBeenCalledTimes(1));
  });

  it("drops an in-flight serialization after the runtime is destroyed", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/deferred.md");
    useDiffStore.setState({
      isOpen: true,
      filePath: "C:/notes/deferred.md",
      oldContent: "# Initial",
    });
    const session = renderRealSession("C:/notes/deferred.md");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    await waitFor(() =>
      expect(markdownMocks.serializeMarkdown).toHaveBeenCalled(),
    );
    await act(async () => {
      await markdownMocks.serializeMarkdown.mock.results[0]?.value;
    });

    const deferred = createDeferred<string>();
    markdownMocks.serializeMarkdown.mockClear();
    markdownMocks.serializeMarkdown.mockImplementationOnce(
      () => deferred.promise,
    );
    session.callbacks.onMarkdownChange.mockClear();
    session.callbacks.onWordCountChange.mockClear();
    const cacheContent = vi.spyOn(editorCache, "setContent");
    const cacheBlocks = vi.spyOn(editorCache, "setBlocks");
    const scheduleSave = vi.spyOn(editorSaveCoordinator, "schedule");
    const updateDiff = vi.spyOn(useDiffStore.getState(), "updateContent");
    const runtime = session.runtime.current!;
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;

    fireEvent.keyDown(scrollContainer, {
      altKey: false,
      ctrlKey: false,
      key: "x",
      metaKey: false,
    });
    act(() => {
      runtime.editor.updateBlock(runtime.editor.document[0], {
        content: "Deferred change",
      });
    });
    const flushPromise = runtime.serializePendingChange();
    await waitFor(() =>
      expect(markdownMocks.serializeMarkdown).toHaveBeenCalledTimes(1),
    );

    runtime.destroy();
    cacheContent.mockClear();
    cacheBlocks.mockClear();
    deferred.resolve("# Deferred change");
    await act(async () => {
      await flushPromise;
    });

    expect(session.callbacks.onMarkdownChange).not.toHaveBeenCalled();
    expect(session.callbacks.onWordCountChange).not.toHaveBeenCalled();
    expect(updateDiff).not.toHaveBeenCalled();
    expect(scheduleSave).not.toHaveBeenCalled();
    expect(cacheContent).not.toHaveBeenCalled();
    expect(cacheBlocks).not.toHaveBeenCalled();

    session.view.unmount();
  });

  it("routes a file-tree drop from the portal editor to its active pane", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/current.md");
    const session = renderRealSession("C:/notes/current.md");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const draggedPath = "C:/notes/dragged.md";
    const dataTransfer = {
      files: [],
      getData: vi.fn(() => draggedPath),
      types: ["application/x-keep-notes-file"],
    } as unknown as DataTransfer;

    fireEvent.dragOver(scrollContainer, { dataTransfer });
    fireEvent.drop(scrollContainer, { dataTransfer });

    expect(session.callbacks.onFileDrop).toHaveBeenCalledWith(draggedPath, {
      groupId: "group-session",
      paneKey: "group-session:tab-session",
      path: "C:/notes/current.md",
      tabId: "tab-session",
    });
    expect(useEditorStore.getState().fileDragTargetGroupId).toBeNull();

    session.view.unmount();
  });

  it("does not target a pane for an internal BlockNote drag", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/current.md");
    const session = renderRealSession("C:/notes/current.md");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const dataTransfer = {
      types: ["blocknote/html", "application/x-keep-notes-file"],
    } as unknown as DataTransfer;

    fireEvent.dragOver(scrollContainer, { dataTransfer });

    expect(useEditorStore.getState().fileDragTargetGroupId).toBeNull();

    session.view.unmount();
  });

  it("moves an internal drop at the document end without native copying", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/end-drop.md");
    const source = "| Key | Value |\n| --- | --- |\n| A | B |";
    const session = renderRealSession("C:/notes/end-drop.md", false, source);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const trailingWidget =
      session.view.container.querySelector<HTMLElement>(".bn-trailing-block")!;
    const dataTransfer = {
      dropEffect: "none",
      getData: vi.fn(() => ""),
      types: ["blocknote/html"],
    } as unknown as DataTransfer;
    const editor = session.runtime.current!.editor;
    const view = editor.prosemirrorView;
    const table = editor.document[0];
    const tablePosition = getNodeById(table.id, view.state.doc)?.posBeforeNode;
    expect(tablePosition).toBeDefined();
    act(() => {
      view.dispatch(
        view.state.tr.setSelection(
          NodeSelection.create(view.state.doc, tablePosition!),
        ),
      );
      view.dragging = {
        move: true,
        slice: view.state.selection.content(),
      };
    });
    const serializedBeforeDrag = await markdownMocks.actualSerializeMarkdown!(
      editor,
      editor.document,
    );

    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    fireEvent.dragStart(scrollContainer, { dataTransfer });
    act(() => {
      editor.setTextCursorPosition(table, "end");
    });
    fireEvent.dragOver(trailingWidget, { dataTransfer });

    const lastBlock = editor.document.at(-1);
    expect(lastBlock?.type).toBe("table");
    expect(dataTransfer.dropEffect).toBe("move");
    expect(scrollContainer).toHaveAttribute("data-block-drop-at-document-end");
    expect(
      session.view.container.querySelector(".bn-trailing-block"),
    ).not.toBeNull();
    await expect(
      markdownMocks.actualSerializeMarkdown!(editor, editor.document),
    ).resolves.toBe(serializedBeforeDrag);

    fireEvent.drop(trailingWidget, { dataTransfer });

    expect(editor.document.map((block) => block.type)).toEqual([
      "paragraph",
      "table",
    ]);
    expect(editor.document[0].content).toMatchObject([{ text: "\n" }]);
    expect(
      editor.document.filter((block) => block.id === table.id),
    ).toHaveLength(1);
    expect(readRichEditorDraggedBlockIds(editor)).toEqual([table.id]);
    expect(scrollContainer).not.toHaveAttribute(
      "data-block-drop-at-document-end",
    );
    expect(
      session.view.container.querySelector(".bn-trailing-block"),
    ).not.toBeNull();
    const serializedAfterDrop = await markdownMocks.actualSerializeMarkdown!(
      editor,
      editor.document,
    );
    expect(serializedAfterDrop).toBe(`<br />\n\n${serializedBeforeDrag}`);
    const reopenedBlocks = await parseMarkdown(editor, serializedAfterDrop);
    expect(reopenedBlocks.map((block) => block.type)).toEqual([
      "paragraph",
      "table",
    ]);
    expect(reopenedBlocks[0].content).toMatchObject([{ text: "\n" }]);

    session.view.unmount();
  });

  it("moves a block to the document end without copying it", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/normalize-end-drop.md");
    const session = renderRealSession(
      "C:/notes/normalize-end-drop.md",
      false,
      "| Key | Value |\n| --- | --- |\n| A | B |\n\nAfter",
    );

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const editor = session.runtime.current!.editor;
    const table = editor.document.find((block) => block.type === "table")!;
    const tableId = table.id;

    act(() => {
      moveRichEditorBlocksToDocumentEnd(editor, [tableId]);
    });

    const blocks = editor.document;
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "table"]);
    expect(blocks.at(-1)?.id).toBe(tableId);
    expect(blocks.filter((block) => block.id === tableId)).toHaveLength(1);
    expect(blocks.filter((block) => block.type === "table")).toHaveLength(1);

    session.view.unmount();
  });

  it("keeps a last block unique when moving it behind itself", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/already-last-end-drop.md");
    const session = renderRealSession(
      "C:/notes/already-last-end-drop.md",
      false,
      "| Key | Value |\n| --- | --- |\n| A | B |",
    );

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const editor = session.runtime.current!.editor;
    const tableId = editor.document[0].id;

    act(() => {
      moveRichEditorBlocksToDocumentEnd(editor, [tableId]);
    });

    expect(editor.document.map((block) => block.type)).toEqual([
      "paragraph",
      "table",
    ]);
    expect(editor.document[0].content).toMatchObject([{ text: "\n" }]);
    expect(
      editor.document.filter((block) => block.id === tableId),
    ).toHaveLength(1);

    act(() => {
      moveRichEditorBlocksToDocumentEnd(editor, [tableId]);
    });

    expect(editor.document.map((block) => block.type)).toEqual([
      "paragraph",
      "paragraph",
      "table",
    ]);
    expect(
      editor.document.filter((block) => block.id === tableId),
    ).toHaveLength(1);

    session.view.unmount();
  });

  it("targets the active pane while a file crosses the portal editor", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/current.md");
    const session = renderRealSession("C:/notes/current.md");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const dataTransfer = {
      types: ["application/x-keep-notes-file"],
    } as unknown as DataTransfer;

    fireEvent.dragOver(scrollContainer, { dataTransfer });

    expect(useEditorStore.getState().fileDragTargetGroupId).toBe(
      "group-session",
    );

    session.view.unmount();
  });

  it("clears the portal pane target when the file leaves the rich editor", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/current.md");
    const session = renderRealSession("C:/notes/current.md");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const dataTransfer = {
      types: ["application/x-keep-notes-file"],
    } as unknown as DataTransfer;
    fireEvent.dragOver(scrollContainer, { dataTransfer });

    fireEvent.dragLeave(scrollContainer, {
      dataTransfer,
      relatedTarget: document.body,
    });

    expect(useEditorStore.getState().fileDragTargetGroupId).toBeNull();

    session.view.unmount();
  });

  it("ignores internal dragleave events without dataTransfer", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/current.md");
    const session = renderRealSession("C:/notes/current.md");

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;

    expect(() =>
      fireEvent.dragLeave(scrollContainer, { relatedTarget: document.body }),
    ).not.toThrow();

    session.view.unmount();
  });

  it("does not rewrite source spacing when explicitly flushed without a rich edit", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    const path = "C:/notes/nested-list-spacing.md";
    const source =
      "# 测试\n\n\n\n* 列表1\n  * 列表2\n  * test22233223222322222`行32内代码` \n  * `2行内代码`\n";
    setupSessionTab(path, { content: source });
    const session = renderRealSession(path, false, source);

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    session.callbacks.onMarkdownChange.mockClear();
    await session.runtime.current!.serializePendingChange({
      reconcileSource: true,
    });

    expect(session.callbacks.onMarkdownChange).not.toHaveBeenCalled();
    session.view.unmount();
  });

  it("stops mousemove events from a removed table block", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/current.md");
    const session = renderRealSession(
      "C:/notes/current.md",
      false,
      "| Key | Value |\n| --- | --- |\n| A | B |",
    );

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const scrollContainer = session.view.container.querySelector<HTMLElement>(
      ".editor-rich-scroll",
    )!;
    const tableContent = scrollContainer.querySelector<HTMLElement>(
      '[data-content-type="table"]',
    )!;
    const blockRoot = tableContent.closest<HTMLElement>("[data-id]")!;
    const tableWrapper =
      tableContent.querySelector<HTMLElement>(".tableWrapper")!;
    const nativeMouseMove = vi.fn();
    tableWrapper.addEventListener("mousemove", nativeMouseMove);
    blockRoot.dataset.id = "removed-table-id";

    fireEvent.mouseMove(tableWrapper);

    expect(nativeMouseMove).not.toHaveBeenCalled();
    tableWrapper.removeEventListener("mousemove", nativeMouseMove);
    session.view.unmount();
  });

  it("stops mousemove events while table handles have no active block", async () => {
    setupMatchMedia();
    setupDomMeasurements();
    setupSessionTab("C:/notes/current.md");
    const session = renderRealSession(
      "C:/notes/current.md",
      false,
      "| Key | Value |\n| --- | --- |\n| A | B |",
    );

    await waitFor(() => expect(session.runtime.current).not.toBeNull());
    const editor = session.runtime.current!.editor;
    const tableContent = editor.prosemirrorView.dom.querySelector<HTMLElement>(
      '[data-content-type="table"]',
    )!;
    const tableWrapper =
      tableContent.querySelector<HTMLElement>(".tableWrapper")!;
    const tableHandlesView = (
      editor.prosemirrorView as unknown as { pluginViews?: unknown[] }
    ).pluginViews?.find(
      (pluginView) =>
        pluginView &&
        typeof pluginView === "object" &&
        "mouseMoveHandler" in pluginView,
    ) as { state?: { block?: unknown } } | undefined;
    expect(tableHandlesView).toBeDefined();
    tableHandlesView!.state = { block: undefined };

    expect(() => fireEvent.mouseMove(tableWrapper)).not.toThrow();

    session.view.unmount();
  });

  it("treats invalid table cell selection positions as no selection", () => {
    const tableHandlesExtension = {
      getCellSelection: vi.fn(() => {
        throw new RangeError("Position -1 out of range");
      }),
    };
    const editor = {
      getExtension: vi.fn(() => tableHandlesExtension),
    } as unknown as CoreBlockNoteEditor;

    expect(patchTableHandlesCellSelection(editor)).toBe(true);
    expect(tableHandlesExtension.getCellSelection()).toBeUndefined();
    expect(patchTableHandlesCellSelection(editor)).toBe(false);
  });
});

function setupSessionTab(
  path: string,
  patch: Partial<EditorPanelGroup["tabs"][number]> = {},
): void {
  useEditorStore.setState({
    activeGroupId: "group-session",
    panelGroups: [
      {
        id: "group-session",
        activeTabId: "tab-session",
        direction: "horizontal",
        tabs: [
          {
            id: "tab-session",
            filePath: path,
            pendingFilePath: null,
            content: "# Initial",
            wordCount: 9,
            isDirty: false,
            reloadKey: 0,
            mode: "rich",
            loadStatus: "ready",
            saveStatus: "clean",
            errorMessage: null,
            parseErrorMessage: null,
            scrollTop: 0,
            ...patch,
          },
        ],
      },
    ],
  });
}

function renderRealSession(
  path: string,
  strict = false,
  sourceContent = "# Initial",
) {
  const session = createRealSession(path, sourceContent);
  const view = render(
    strict ? createElement(StrictMode, null, session.editor) : session.editor,
  );
  return { ...session, view };
}

function createRealSession(path: string, sourceContent = "# Initial") {
  const runtime = { current: null as RichBlockNoteRuntime | null };
  const callbacks = {
    onFileDrop: vi.fn(),
    onDocumentChange: vi.fn(),
    onMarkdownUnchanged: vi.fn(),
    onMarkdownChange: vi.fn((content: string) => {
      const diffState = useDiffStore.getState();
      if (diffState.isOpen && diffState.filePath === path) {
        diffState.updateContent(diffState.oldContent, content);
      }
      editorSaveCoordinator.schedule(path, content);
    }),
    onWordCountChange: vi.fn(),
    onParseStateChange: vi.fn(),
    onSerializationError: vi.fn(),
  };
  const controller: RichEditorSessionController = {
    path,
    getActiveBinding: () => ({
      groupId: "group-session",
      tabId: "tab-session",
      paneKey: "group-session:tab-session",
      path,
    }),
    getBoundTabIds: () => ["tab-session"],
    onFileDrop: callbacks.onFileDrop,
    onDocumentChange: callbacks.onDocumentChange,
    onMarkdownUnchanged: callbacks.onMarkdownUnchanged,
    onMarkdownChange: callbacks.onMarkdownChange,
    onWordCountChange: callbacks.onWordCountChange,
    onParseStateChange: callbacks.onParseStateChange,
    onSerializationError: callbacks.onSerializationError,
    onRuntimeReady: (nextRuntime) => {
      runtime.current = nextRuntime;
      return () => {
        if (runtime.current === nextRuntime) runtime.current = null;
      };
    },
  };
  const surface = document.createElement("div");
  surface.dataset.activePaneKey = "group-session:tab-session";
  const editor = createElement(BlockNoteEditor, {
    content: sourceContent,
    controller,
    reloadKey: 0,
    surface,
  });
  return { callbacks, controller, editor, runtime, surface };
}

function surfaceAsAnotherPane(surface: HTMLElement): void {
  surface.dataset.activePaneKey = "group-other:tab-other";
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

const BlockNoteView = BaseBlockNoteView<
  typeof editorSchema.blockSchema,
  typeof editorSchema.inlineContentSchema,
  typeof editorSchema.styleSchema
>;
