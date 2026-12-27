import { observeCodeBlock } from "./editor-code-block-visibility";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  foldNodeProp,
  foldService,
  foldedRanges,
  HighlightStyle,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  type Extension,
} from "@codemirror/state";
import {
  crosshairCursor,
  dropCursor,
  EditorView as CodeMirrorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type ViewUpdate,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { BlockNoteEditor as CoreBlockNoteEditor } from "@blocknote/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { closeHistory, redo, undo } from "@tiptap/pm/history";
import type { EditorView as ProseMirrorView } from "@tiptap/pm/view";

import {
  CODE_BLOCK_LANGUAGE_OPTIONS,
  findCodeBlockLanguage,
  getCodeBlockHighlightMode,
  getCodeBlockLanguageShortLabel,
  getSupportedCodeBlockLanguageId,
  searchCodeBlockLanguages,
} from "./editor-code-block-languages";
import {
  getImmediateCodeBlockLanguageExtension,
  loadCodeBlockLanguageExtension,
} from "./editor-code-block-language-support";
import {
  getCodeBlockFoldRanges,
  isStaticImportStartLine,
} from "./editor-code-folding";
import { steadyCodeSelection } from "./editor-code-selection";

interface CodeBlockNodeViewProps {
  editor?: {
    view?: ProseMirrorView;
    schema?: Schema;
  };
  getPos?: () => number | undefined;
  node?: ProseMirrorNode;
}

interface CodeBlockRenderContext {
  props?: CodeBlockNodeViewProps;
  renderType?: "dom" | "nodeView";
}

interface Block {
  id: string;
  props: Record<string, unknown>;
  content?: unknown;
}

type BlockNoteEditor = Pick<
  CoreBlockNoteEditor,
  "prosemirrorView" | "undo" | "isEditable"
> & {
  updateBlock(
    block: { id: string },
    update: { props: { language: string } },
  ): unknown;
};

interface EditorCodeBlockNodeViewOptions {
  block: Block;
  editor: BlockNoteEditor;
  props?: CodeBlockNodeViewProps;
}

const codeMirrorFallbackFoldRangeCache = new WeakMap<
  object,
  Map<number, { from: number; to: number }>
>();

function getCodeMirrorLanguageExtension(language: string): Extension {
  if (getCodeBlockHighlightMode(language) === "plain") {
    return Prec.high(editorPlainCodeMirrorTheme);
  }
  return getImmediateCodeBlockLanguageExtension(language) ?? [];
}

const editorCodeMirrorTheme = CodeMirrorView.theme({
  "&": {
    backgroundColor: "var(--editor-code-block-bg)",
    color: "var(--editor-code-block-text)",
    fontSize: "0.88em",
  },
  ".cm-scroller": {
    fontFamily: '"SF Mono", "Fira Code", Consolas, "Courier New", monospace',
    lineHeight: "1.6rem",
  },
  ".cm-content": {
    fontWeight: "600",
    minWidth: "max-content",
    padding: "0.5rem 0.5rem 0.5rem 0",
  },
  ".cm-line": {
    padding: "0",
  },
  ".cm-gutters": {
    backgroundColor: "var(--editor-code-block-bg)",
    borderRight: "0",
    color: "var(--editor-code-block-muted)",
    padding: "0 0.25rem 0 0.75rem",
  },
  ".cm-gutterElement": {
    lineHeight: "1.6rem",
    minHeight: "0",
    padding: "0 0.35rem 0 0",
  },
  ".cm-foldGutter .cm-gutterElement": {
    cursor: "pointer",
    alignItems: "center",
    display: "flex",
    justifyContent: "center",
    minWidth: "1rem",
    padding: "0 0.125rem 0 0",
  },
  ".editor-code-block__fold-marker": {
    alignItems: "center",
    display: "inline-flex",
    height: "0.875rem",
    justifyContent: "center",
    width: "0.875rem",
  },
  ".editor-code-block__fold-marker svg": {
    display: "block",
    height: "0.875rem",
    width: "0.875rem",
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "transparent",
  },
  "&.cm-focused .cm-cursor": {
    borderLeftColor: "var(--editor-code-block-cursor)",
    borderLeftStyle: "solid",
    borderLeftWidth: "var(--editor-code-block-cursor-width, 2px)",
  },
  "&:not(.cm-focused) .cm-cursor": {
    borderLeftColor: "transparent",
  },
  "&.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--accent-color)",
  },
  "&:not(.cm-focused) .cm-selectionBackground": {
    backgroundColor: "transparent",
  },
  "&.cm-focused": {
    outline: "none",
  },
});

const editorPlainCodeMirrorTheme = CodeMirrorView.theme({
  ".cm-scroller": {
    fontFamily:
      '"PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif',
  },
  ".cm-content": {
    color: "var(--editor-code-block-text)",
    fontWeight: "400",
  },
});

const editorCodeMirrorHighlightStyle = HighlightStyle.define([
  {
    tag: [
      t.keyword,
      t.controlKeyword,
      t.definitionKeyword,
      t.moduleKeyword,
      t.modifier,
      t.operatorKeyword,
      t.atom,
      t.null,
      t.bool,
    ],
    color: "var(--editor-code-token-keyword)",
    fontWeight: "700",
  },
  {
    tag: [t.string, t.character, t.attributeValue, t.docString],
    color: "var(--editor-code-token-string)",
    fontWeight: "700",
  },
  {
    tag: [t.number, t.integer, t.float, t.literal],
    color: "var(--editor-code-token-number)",
    fontWeight: "700",
  },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName)],
    color: "var(--editor-code-token-function)",
    fontWeight: "700",
  },
  {
    tag: [t.className, t.typeName, t.namespace],
    color: "var(--editor-code-token-type)",
    fontWeight: "700",
  },
  {
    tag: [t.tagName, t.variableName],
    color: "var(--editor-code-token-variable)",
    fontWeight: "700",
  },
  {
    tag: [t.propertyName, t.attributeName, t.labelName],
    color: "var(--editor-code-token-property)",
    fontWeight: "700",
  },
  {
    tag: [
      t.operator,
      t.arithmeticOperator,
      t.compareOperator,
      t.logicOperator,
      t.definitionOperator,
      t.separator,
      t.punctuation,
    ],
    color: "var(--editor-code-token-operator)",
  },
  {
    tag: [t.comment, t.lineComment, t.blockComment, t.docComment],
    color: "var(--editor-code-token-comment)",
    fontStyle: "italic",
  },
  {
    tag: [t.heading, t.strong],
    color: "var(--editor-code-token-heading)",
    fontWeight: "700",
  },
  {
    tag: [t.link, t.url],
    color: "var(--editor-code-token-link)",
  },
]);

function getCodeMirrorFallbackFoldRanges(state: EditorState) {
  const cachedRanges = codeMirrorFallbackFoldRangeCache.get(state.doc);
  if (cachedRanges) return cachedRanges;

  const rangesByStartPosition = new Map<number, { from: number; to: number }>();

  for (const range of getCodeBlockFoldRanges(state.doc.toString())) {
    const startLine = state.doc.line(range.startLine);
    const endLine = state.doc.line(range.endLine);
    // 纯文本或解析器尚未就绪时，闭括号后面的 else、catch 和同行语句也要可见。
    const sharedEnd =
      !isStaticImportStartLine(startLine.text) &&
      /^\s*[}\])](?=\s*\S)/.test(endLine.text);
    const foldRange = {
      from: startLine.to,
      to: sharedEnd ? endLine.from + endLine.text.search(/\S/) : endLine.to,
    };

    if (foldRange.to > foldRange.from) {
      rangesByStartPosition.set(startLine.from, foldRange);
    }
  }

  codeMirrorFallbackFoldRangeCache.set(state.doc, rangesByStartPosition);

  return rangesByStartPosition;
}

function getCodeMirrorFallbackFoldRange(
  state: EditorState,
  lineStart: number,
  lineEnd: number,
) {
  const fallback = getCodeMirrorFallbackFoldRanges(state).get(lineStart);
  if (!fallback) return null;
  // 保留连续 import 的合并折叠。普通作用域优先用语法树提供的字符边界。
  if (isStaticImportStartLine(state.doc.lineAt(lineStart).text))
    return fallback;
  const stack = syntaxTree(state).resolveStack(lineEnd, 1);
  for (let cursor: typeof stack | null = stack; cursor; cursor = cursor.next) {
    const node = cursor.node;
    if (node.to <= lineEnd) continue;
    const range = node.type.prop(foldNodeProp)?.(node, state);
    if (
      range &&
      range.from >= lineStart &&
      range.from <= lineEnd &&
      range.to > lineEnd
    )
      return range;
  }
  return fallback;
}

function isInsideFoldedCodeMirrorRange(view: CodeMirrorView, position: number) {
  let isInside = false;

  foldedRanges(view.state).between(position, position, (from, to) => {
    if (from < position && to > position) isInside = true;
  });

  return isInside;
}

function stopCodeMirrorControlEvent(event: Event) {
  event.preventDefault();
  event.stopPropagation();
}

function stopCodeMirrorBubbleEvent(event: Event) {
  event.stopPropagation();
}

export function shouldStopEditorCodeBlockNodeViewEvent(event: Event): boolean {
  const target = event.target instanceof Element ? event.target : null;
  const isCodeMirrorContent = Boolean(target?.closest(".cm-content"));

  // 外层编辑器拖选经过代码内容区时，需要继续接收移动和释放事件来扩展块级选区。
  if (
    isCodeMirrorContent &&
    ["mousemove", "mouseup", "pointermove", "pointerup"].includes(event.type)
  ) {
    return false;
  }

  return true;
}

function readBlockContentText(block: Block): string {
  const content = block.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((item) => {
      if (typeof item !== "object" || item === null) return "";
      if ("text" in item && typeof item.text === "string") return item.text;
      if ("content" in item && Array.isArray(item.content)) {
        return item.content
          .map((child: unknown) =>
            typeof child === "object" &&
            child !== null &&
            "text" in child &&
            typeof child.text === "string"
              ? child.text
              : "",
          )
          .join("");
      }

      return "";
    })
    .join("");
}

function createExternalCodeBlockHtml(block: Block) {
  const language =
    "language" in block.props && typeof block.props.language === "string"
      ? block.props.language
      : "text";
  const pre = document.createElement("pre");
  const code = document.createElement("code");

  code.className = `language-${language}`;
  code.dataset.language = language;
  code.textContent = readBlockContentText(block);
  pre.appendChild(code);

  return { dom: pre };
}

function createIconSvg(path: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const svgPath = document.createElementNS(
    "http://www.w3.org/2000/svg",
    "path",
  );
  svgPath.setAttribute("d", path);
  svg.appendChild(svgPath);

  return svg;
}

function createCodeFoldMarker(open: boolean) {
  const marker = document.createElement("span");
  marker.className = "editor-code-block__fold-marker";
  marker.title = open ? "Fold line" : "Unfold line";
  marker.appendChild(createIconSvg(open ? "m7 10 5 5 5-5" : "m10 7 5 5-5 5"));

  return marker;
}

function createCopyIconSvg() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2",
  );

  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("x", "8");
  rect.setAttribute("y", "2");
  rect.setAttribute("width", "8");
  rect.setAttribute("height", "4");
  rect.setAttribute("rx", "1");
  rect.setAttribute("ry", "1");

  svg.append(path, rect);

  return svg;
}

function createCheckIconSvg() {
  return createIconSvg("M20 6 9 17l-5-5");
}

function resetOuterClickSequence(
  view:
    | (ProseMirrorView & { input?: { lastClick?: { time: number } } })
    | undefined,
) {
  // 代码块拦截了自己的鼠标事件，ProseMirror 看不到中间点击，容易把再次点击正文误判为三击。
  // 当前版本没有公开的重置接口，仅在已知的内部字段存在时使上次点击过期。
  try {
    const lastClick = view?.input?.lastClick;
    if (typeof lastClick?.time === "number") lastClick.time = 0;
  } catch {
    // 挂载前或卸载后，Tiptap 的视图代理会拒绝读取内部属性。
  }
}

function getMountedProseMirrorView(editor: BlockNoteEditor) {
  try {
    return editor.prosemirrorView;
  } catch {
    return undefined;
  }
}

function getNodeViewProseMirrorView(props: CodeBlockNodeViewProps | undefined) {
  try {
    return props?.editor?.view;
  } catch {
    return undefined;
  }
}

function getProseMirrorRoot(view: ProseMirrorView | undefined) {
  try {
    return view?.root;
  } catch {
    return undefined;
  }
}

let languageListSequence = 0;

class EditorCodeBlockNodeView {
  public readonly dom: HTMLElement;

  private codeMirror: CodeMirrorView | null = null;
  private readonly host: HTMLElement;
  private readonly stopObserving: () => void;
  private releaseTimer: number | null = null;

  private codeMirrorLanguage = new Compartment();

  private isUpdatingFromProseMirror = false;

  private needsHistoryBoundary = true;

  private codeComposition: symbol | null = null;

  private language: string;
  private languageLoadGeneration = 0;

  private languageButton!: HTMLButtonElement;

  private popover: HTMLDivElement | null = null;

  private releaseLanguageLayout?: () => void;

  private node?: ProseMirrorNode;

  private readonly block: Block;

  private readonly editor: BlockNoteEditor;

  private readonly getPos?: () => number | undefined;

  private readonly prosemirrorView?: ProseMirrorView;

  private copyResetTimer: number | null = null;

  private focusAfterMountFrame: number | null = null;

  private resizeMeasureFrame: number | null = null;

  private resizeObserver: ResizeObserver | null = null;

  private readonly scheduleCodeMirrorMeasure = () => {
    if (!this.codeMirror || this.resizeMeasureFrame !== null) return;

    this.resizeMeasureFrame = window.requestAnimationFrame(() => {
      this.resizeMeasureFrame = null;
      if (!this.dom.isConnected) return;

      // 拆分面板初次显示或尺寸变化后，重新测量 CodeMirror，确保行号和高亮视口同步。
      this.codeMirror?.requestMeasure();
    });
  };

  private readonly closeLanguagePickerOnPointerDown = (event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Node)) {
      this.closeLanguagePicker();
      return;
    }

    if (
      this.popover?.contains(target) ||
      this.languageButton.contains(target)
    ) {
      return;
    }

    this.closeLanguagePicker();
  };

  private readonly handleNativeKeyDown = (event: KeyboardEvent) => {
    if (
      event.key.toLowerCase() === "a" &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.selectAllCode();
      return;
    }

    if (event.key === "Backspace" && this.deleteEmptyCodeBlock()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  private readonly focusCodeMirrorFromShell = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (
      target?.closest(
        [
          ".editor-code-block__toolbar",
          ".editor-code-block-language-popover",
        ].join(", "),
      )
    ) {
      return;
    }

    // 点击代码正文、普通 gutter 或其他非控件区域时，让焦点回到 CodeMirror，并刷新空行光标层。
    this.focusCodeMirrorAndRefreshCursor();
  };

  constructor({ block, editor, props }: EditorCodeBlockNodeViewOptions) {
    this.block = block;
    this.editor = editor;
    this.node = props?.node;
    this.getPos = props?.getPos;
    this.prosemirrorView =
      getNodeViewProseMirrorView(props) ?? getMountedProseMirrorView(editor);
    this.language = this.getLanguage(block, this.node);

    this.dom = document.createElement("div");
    this.dom.className =
      "editor-code-block-shell editor-code-block relative rounded-md border border-[var(--border-color)] bg-[var(--bg-secondary)]";
    this.dom.dataset.language = this.language;
    this.dom.dataset.highlightMode = getCodeBlockHighlightMode(this.language);
    this.dom.contentEditable = "false";

    const toolbar = this.createToolbar();
    const body = document.createElement("div");
    body.className = "editor-code-block__body";

    const codePane = document.createElement("div");
    codePane.className = "editor-code-block__code-pane";

    const codeMirrorHost = document.createElement("div");
    codeMirrorHost.className = "editor-code-block__codemirror";
    codeMirrorHost.dataset.testid = "editor-code-block-codemirror";

    codePane.appendChild(codeMirrorHost);
    body.appendChild(codePane);
    this.dom.append(toolbar, body);

    this.host = codeMirrorHost;
    this.showPlaceholder();
    this.dom.addEventListener("mousedown", this.focusCodeMirrorFromShell);
    this.stopObserving = observeCodeBlock(this.dom, (visible) => {
      if (visible) {
        this.mountCodeMirror();
      } else if (this.codeMirror && this.releaseTimer === null) {
        // 给快速滚动和标签往返留出缓冲，不在每次越过可见边界时重建视图。
        this.releaseTimer = window.setTimeout(() => {
          this.releaseTimer = null;
          const view = this.codeMirror;
          if (
            !view ||
            view.hasFocus ||
            view.composing ||
            this.popover ||
            this.dom.contains(document.activeElement) ||
            this.isProseMirrorSelectionInsideBlock() ||
            foldedRanges(view.state).size
          )
            return;
          this.releaseCodeMirror();
          this.showPlaceholder();
        }, 500);
      }
    });
  }

  private readText() {
    return this.node?.textContent ?? readBlockContentText(this.block);
  }

  private showPlaceholder() {
    const pre = document.createElement("pre");
    pre.className = "editor-code-block__placeholder";
    pre.tabIndex = 0;
    const code = document.createElement("code");
    code.className = "editor-code-block__content";
    code.textContent = this.readText();
    pre.appendChild(code);
    pre.addEventListener("focus", () => this.mountCodeMirror().focus());
    pre.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      // 快速跳转时首击可能仍命中占位文本，按点击坐标放置光标。
      const view = this.mountCodeMirror();
      const position = view.posAtCoords(
        { x: event.clientX, y: event.clientY },
        false,
      );
      view.focus();
      view.dispatch({ selection: { anchor: position } });
    });
    this.host.replaceChildren(pre);
  }

  private mountCodeMirror(): CodeMirrorView {
    if (this.releaseTimer !== null) {
      window.clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    if (this.codeMirror) return this.codeMirror;
    this.host.replaceChildren();
    const view = new CodeMirrorView({
      parent: this.host,
      root: getProseMirrorRoot(this.prosemirrorView),
      state: EditorState.create({
        doc: this.readText(),
        extensions: this.getCodeMirrorExtensions(),
      }),
    });
    this.codeMirror = view;
    view.contentDOM.addEventListener("keydown", this.handleNativeKeyDown, true);
    this.loadDeferredLanguage(this.language);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(this.scheduleCodeMirrorMeasure);
      this.resizeObserver.observe(this.dom);
    }
    this.scheduleCodeMirrorMeasure();
    this.focusAfterMountFrame = window.requestAnimationFrame(() => {
      this.focusAfterMountFrame = null;
      if (!this.dom.isConnected) {
        return;
      }
      view.requestMeasure();
      if (!this.isProseMirrorSelectionInsideBlock()) return;
      if (!view.hasFocus && !this.prosemirrorView?.hasFocus()) return;

      // CodeMirror 在 NodeView 挂载前可能无法测出空行坐标，挂载后重新派发选区以生成光标。
      this.focusCodeMirrorAndRefreshCursor();
    });
    return view;
  }

  public stopEvent = (event: Event) =>
    shouldStopEditorCodeBlockNodeViewEvent(event);

  public ignoreMutation = () => {
    return true;
  };

  public destroy = () => {
    this.stopObserving();
    if (this.releaseTimer !== null) window.clearTimeout(this.releaseTimer);
    this.dom.removeEventListener("mousedown", this.focusCodeMirrorFromShell);
    this.closeLanguagePicker();
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    this.releaseCodeMirror();
  };

  private releaseCodeMirror() {
    this.languageLoadGeneration += 1;
    if (this.focusAfterMountFrame !== null) {
      window.cancelAnimationFrame(this.focusAfterMountFrame);
      this.focusAfterMountFrame = null;
    }
    if (this.resizeMeasureFrame !== null) {
      window.cancelAnimationFrame(this.resizeMeasureFrame);
      this.resizeMeasureFrame = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.codeMirror?.contentDOM.removeEventListener(
      "keydown",
      this.handleNativeKeyDown,
      true,
    );
    this.codeMirror?.destroy();
    this.codeMirror = null;
  }

  public selectNode = () => {
    this.mountCodeMirror().focus();
  };

  public deselectNode = () => {
    // 内部 CodeMirror 同步文本选区时会取消外层节点选区，此时仍需保留代码编辑焦点。
    if (this.isProseMirrorSelectionInsideBlock()) return;

    this.codeMirror?.contentDOM.blur();
  };

  public setSelection = (anchor: number, head: number) => {
    const view = this.mountCodeMirror();
    view.focus();

    // pane 恢复的外部选择可能落在折叠区内部；CodeMirror 会因此自动展开，需保留原折叠状态。
    if (isInsideFoldedCodeMirrorRange(view, head)) return;

    view.dispatch({
      selection: EditorSelection.range(anchor, head),
    });
  };

  public update = (node: ProseMirrorNode) => {
    if (node.type.name !== "codeBlock") return false;

    this.node = node;
    if (this.codeMirror) {
      this.syncCodeMirrorDocument(node.textContent);
    } else {
      const code = this.host.querySelector("code");
      if (code && code.textContent !== node.textContent)
        code.textContent = node.textContent;
    }
    this.setLanguage(this.getLanguage(this.block, node), false);
    this.scheduleCodeMirrorMeasure();

    return true;
  };

  private isProseMirrorSelectionInsideBlock() {
    const position = this.getPos?.();
    const selection = this.prosemirrorView?.state.selection;
    if (position === undefined || !selection) return false;

    const contentFrom = position + 1;
    const contentTo =
      contentFrom + (this.node?.content.size ?? this.readText().length);

    return selection.from >= contentFrom && selection.to <= contentTo;
  }

  private focusCodeMirrorAndRefreshCursor() {
    const view = this.mountCodeMirror();
    view.focus();
    view.dispatch({ selection: view.state.selection });
  }

  private getCodeMirrorExtensions(): Extension[] {
    return [
      Prec.highest(
        keymap.of([
          {
            key: "Backspace",
            run: () => this.deleteEmptyCodeBlock(),
          },
          {
            key: "Mod-a",
            run: () => {
              this.selectAllCode();

              return true;
            },
          },
          {
            key: "Enter",
            run: () => {
              // 换行与下一行内容组成独立撤销单元，避免一次撤回清空多行输入。
              this.needsHistoryBoundary = true;

              return false;
            },
          },
          {
            key: "Mod-z",
            run: () => this.runDocumentHistory(false),
            preventDefault: true,
          },
          {
            key: "Mod-Shift-z",
            run: () => this.runDocumentHistory(true),
            preventDefault: true,
          },
          {
            key: "Mod-y",
            run: () => this.runDocumentHistory(true),
            preventDefault: true,
          },
        ]),
      ),
      lineNumbers(),
      foldGutter({
        markerDOM: createCodeFoldMarker,
        domEventHandlers: {
          click: (_view, _line, event) => {
            // 阻止事件传到外层，交给 CodeMirror 选择可见的最外层折叠，保留内部折叠。
            stopCodeMirrorControlEvent(event);
            return false;
          },
          mousedown: (_view, _line, event) => {
            stopCodeMirrorBubbleEvent(event);

            return false;
          },
          pointerdown: (_view, _line, event) => {
            stopCodeMirrorBubbleEvent(event);

            return false;
          },
        },
      }),
      foldService.of(getCodeMirrorFallbackFoldRange),
      codeFolding(),
      steadyCodeSelection,
      dropCursor(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      bracketMatching(),
      syntaxHighlighting(editorCodeMirrorHighlightStyle, {
        fallback: true,
      }),
      indentUnit.of("  "),
      EditorState.tabSize.of(2),
      editorCodeMirrorTheme,
      this.codeMirrorLanguage.of(getCodeMirrorLanguageExtension(this.language)),
      EditorState.readOnly.of(!this.editor.isEditable),
      EditorState.changeFilter.of(() => this.editor.isEditable),
      CodeMirrorView.domEventHandlers({
        focus: () => {
          resetOuterClickSequence(this.prosemirrorView);
          return false;
        },
        beforeinput: (event) => {
          if (
            event.inputType !== "historyUndo" &&
            event.inputType !== "historyRedo"
          )
            return false;

          // Electron 菜单和系统编辑命令也必须使用文档历史，不能落入浏览器原生撤销栈。
          event.preventDefault();
          this.runDocumentHistory(event.inputType === "historyRedo");
          return true;
        },
        keydown: (event) => {
          if (
            event.key.toLowerCase() === "a" &&
            (event.metaKey || event.ctrlKey) &&
            !event.altKey
          ) {
            event.preventDefault();
            event.stopPropagation();
            this.selectAllCode();

            return true;
          }

          if (event.key === "Backspace" && this.deleteEmptyCodeBlock()) {
            event.preventDefault();

            return true;
          }

          return false;
        },
      }),
      CodeMirrorView.updateListener.of((update) => this.forwardUpdate(update)),
      keymap.of([indentWithTab, ...defaultKeymap, ...foldKeymap]),
    ];
  }

  private runDocumentHistory(isRedo: boolean) {
    const view = this.prosemirrorView;
    if (!view || !this.editor.isEditable) return false;

    // 所有代码块与正文共享同一时间顺序，节点重建后仍能继续撤销和重做。
    const handled = (isRedo ? redo : undo)(view.state, view.dispatch);
    if (handled) view.focus();
    return handled;
  }

  private forwardUpdate(update: ViewUpdate) {
    if (update.focusChanged) this.needsHistoryBoundary = true;
    if (this.isUpdatingFromProseMirror || !this.codeMirror) return;
    // 窗口失焦后输入法仍可能提交最后一笔。正文必须同步，只有选区跟随当前活动元素。
    const ownsSelection =
      this.codeMirror.root.activeElement === this.codeMirror.contentDOM;
    if (!ownsSelection && !update.docChanged) return;

    const view = this.prosemirrorView;
    const getPos = this.getPos;
    if (!view || !getPos) return;

    const pos = getPos();
    if (pos === undefined) return;

    const offset = pos + 1;
    const selection = update.state.selection.main;
    const nextSelectionFrom = offset + selection.anchor;
    const nextSelectionTo = offset + selection.head;
    const currentSelection = view.state.selection;

    if (
      !update.docChanged &&
      currentSelection.anchor === nextSelectionFrom &&
      currentSelection.head === nextSelectionTo
    ) {
      return;
    }

    let tr = view.state.tr;
    if (update.docChanged) {
      const isComposition = update.transactions.some((transaction) =>
        transaction.isUserEvent("input.type.compose"),
      );
      if (isComposition) {
        if (
          !this.codeComposition ||
          update.transactions.some((transaction) =>
            transaction.isUserEvent("input.type.compose.start"),
          )
        )
          this.codeComposition = Symbol("code-composition");
        // 同一次输入法组词可能跨越防抖时间，候选文字更新仍属于一个撤销单元。
        tr.setMeta("composition", this.codeComposition);
      } else {
        this.codeComposition = null;
      }
    }
    if (update.docChanged && this.needsHistoryBoundary) {
      // 首次输入与代码块创建分开；再次进入代码块也不能合并此前的正文操作。
      closeHistory(tr);
      this.needsHistoryBoundary = false;
    }
    const isIsolatedInput = update.transactions.some(
      (transaction) =>
        transaction.isUserEvent("input.paste") ||
        transaction.isUserEvent("input.drop"),
    );
    if (isIsolatedInput) closeHistory(tr);
    let changeOffset = offset;

    update.changes.iterChanges((fromA, toA, fromB, toB, text) => {
      const insertText = text.toString();

      if (insertText.length > 0) {
        tr = tr.replaceWith(
          changeOffset + fromA,
          changeOffset + toA,
          view.state.schema.text(insertText),
        );
      } else {
        tr = tr.delete(changeOffset + fromA, changeOffset + toA);
      }

      changeOffset += toB - fromB - (toA - fromA);
    });

    if (ownsSelection) {
      tr = tr.setSelection(
        TextSelection.create(tr.doc, nextSelectionFrom, nextSelectionTo),
      );
    }
    view.dispatch(tr);
    if (isIsolatedInput) this.needsHistoryBoundary = true;
  }

  private selectAllCode() {
    if (!this.codeMirror) return;
    this.codeMirror.dispatch({
      selection: EditorSelection.range(0, this.codeMirror.state.doc.length),
      scrollIntoView: true,
    });
  }

  private deleteEmptyCodeBlock() {
    if (!this.codeMirror) return false;
    const selection = this.codeMirror.state.selection.main;
    const isAtEmptyStart =
      this.codeMirror.state.doc.lines === 1 &&
      this.codeMirror.state.doc.line(1).text.length === 0 &&
      selection.empty &&
      selection.anchor === 0;

    if (!isAtEmptyStart) return false;

    const view = this.prosemirrorView;
    const pos = this.getPos?.();
    if (!view || pos === undefined) return false;

    const paragraph = view.state.schema.nodes.paragraph?.createChecked(
      {},
      this.node?.content,
    );
    if (!paragraph) return false;

    // 与 Milkdown 一样，空代码块退格时直接替换为普通段落，避免留下 ```language 的壳。
    const tr = view.state.tr.replaceWith(
      pos,
      pos + (this.node?.nodeSize ?? 1),
      paragraph,
    );
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos)));

    view.dispatch(tr);
    view.focus();

    return true;
  }

  private syncCodeMirrorDocument(nextCodeText: string) {
    if (!this.codeMirror) return;
    const previous = this.codeMirror.state.doc.toString();
    if (previous === nextCodeText) return;

    // 撤销和重做由外层文档驱动，只替换变化区间，让 CodeMirror 映射未修改区域的折叠状态。
    let from = 0;
    let to = previous.length;
    let nextTo = nextCodeText.length;
    while (from < to && from < nextTo && previous[from] === nextCodeText[from])
      from++;
    while (
      to > from &&
      nextTo > from &&
      previous[to - 1] === nextCodeText[nextTo - 1]
    ) {
      to--;
      nextTo--;
    }

    this.isUpdatingFromProseMirror = true;
    try {
      this.codeMirror.dispatch({
        changes: {
          from,
          to,
          insert: nextCodeText.slice(from, nextTo),
        },
      });
    } finally {
      this.isUpdatingFromProseMirror = false;
    }
  }

  private getLanguage(block: Block, node?: ProseMirrorNode) {
    const nodeLanguage = node?.attrs.language;
    if (typeof nodeLanguage === "string") {
      return getSupportedCodeBlockLanguageId(nodeLanguage);
    }

    const blockLanguage =
      "language" in block.props && typeof block.props.language === "string"
        ? block.props.language
        : "text";

    return getSupportedCodeBlockLanguageId(blockLanguage);
  }

  private setLanguage(nextLanguage: string, shouldDispatch = true) {
    const normalizedLanguage = getSupportedCodeBlockLanguageId(nextLanguage);
    if (this.language === normalizedLanguage) return;

    this.language = normalizedLanguage;
    this.dom.dataset.language = normalizedLanguage;
    this.dom.dataset.highlightMode =
      getCodeBlockHighlightMode(normalizedLanguage);
    this.languageButton.querySelector("span")!.textContent =
      getCodeBlockLanguageShortLabel(normalizedLanguage);
    this.codeMirror?.dispatch({
      effects: this.codeMirrorLanguage.reconfigure(
        getCodeMirrorLanguageExtension(normalizedLanguage),
      ),
    });
    this.scheduleCodeMirrorMeasure();
    if (this.codeMirror) this.loadDeferredLanguage(normalizedLanguage);

    if (!shouldDispatch) return;

    const view = this.prosemirrorView;
    const pos = this.getPos?.();
    if (view && pos !== undefined) {
      view.dispatch(
        view.state.tr.setNodeAttribute(pos, "language", normalizedLanguage),
      );
      return;
    }

    this.editor.updateBlock(this.block, {
      props: { language: normalizedLanguage },
    });
  }

  private loadDeferredLanguage(language: string) {
    this.languageLoadGeneration += 1;
    const generation = this.languageLoadGeneration;
    if (
      getCodeBlockHighlightMode(language) === "plain" ||
      getImmediateCodeBlockLanguageExtension(language)
    ) {
      return;
    }

    void loadCodeBlockLanguageExtension(language).then((extension) => {
      if (
        !extension ||
        !this.codeMirror ||
        generation !== this.languageLoadGeneration ||
        language !== this.language
      ) {
        return;
      }
      this.codeMirror.dispatch({
        effects: this.codeMirrorLanguage.reconfigure(extension),
      });
      this.scheduleCodeMirrorMeasure();
    });
  }

  private createToolbar() {
    const toolbar = document.createElement("div");
    toolbar.className =
      "editor-code-block__toolbar flex items-center justify-between gap-2 border-b border-[var(--border-color)] px-2 py-1";

    const languageWrap = document.createElement("div");
    languageWrap.className = "editor-code-block__language-wrap relative";

    this.languageButton = document.createElement("button");
    this.languageButton.type = "button";
    this.languageButton.ariaLabel = "Change code language";
    this.languageButton.ariaHasPopup = "dialog";
    this.languageButton.ariaExpanded = "false";
    this.languageButton.className =
      "editor-code-block-language-trigger editor-code-block__language-button inline-flex h-7 items-center gap-1.5 rounded px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--button-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent-color)]";
    const label = document.createElement("span");
    label.textContent = getCodeBlockLanguageShortLabel(this.language);
    this.languageButton.append(label, createIconSvg("m6 9 6 6 6-6"));
    this.languageButton.addEventListener(
      "mousedown",
      stopCodeMirrorControlEvent,
    );
    this.languageButton.addEventListener("click", (event) => {
      stopCodeMirrorControlEvent(event);
      this.toggleLanguagePicker(languageWrap);
    });

    languageWrap.appendChild(this.languageButton);

    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.ariaLabel = "Copy code";
    copyButton.className =
      "editor-code-block-copy editor-code-block__copy-button inline-flex h-7 items-center justify-center rounded text-xs text-[var(--text-secondary)] hover:bg-[var(--button-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent-color)]";
    copyButton.appendChild(createCopyIconSvg());
    copyButton.addEventListener("mousedown", stopCodeMirrorControlEvent);
    copyButton.addEventListener("click", async (event) => {
      stopCodeMirrorControlEvent(event);
      // 剪贴板不可用或写入被拒绝时保留重试入口，不能误报成功。
      let copied = false;
      try {
        await navigator.clipboard.writeText(
          this.codeMirror?.state.doc.toString() ?? this.readText(),
        );
        copied = true;
      } catch {
        copied = false;
      }
      if (!this.dom.isConnected) return;
      copyButton.replaceChildren(copied ? createCheckIconSvg() : "!");
      copyButton.dataset.copied = String(copied);
      copyButton.ariaLabel = copied ? "Code copied" : "Copy failed";
      copyButton.title = copied ? "已复制" : "复制失败，请重试";
      if (this.copyResetTimer !== null) {
        window.clearTimeout(this.copyResetTimer);
      }
      this.copyResetTimer = window.setTimeout(() => {
        copyButton.replaceChildren(createCopyIconSvg());
        delete copyButton.dataset.copied;
        copyButton.ariaLabel = "Copy code";
        copyButton.removeAttribute("title");
        this.copyResetTimer = null;
      }, 1200);
    });

    toolbar.append(languageWrap, copyButton);

    return toolbar;
  }

  private toggleLanguagePicker(parent: HTMLElement) {
    if (this.popover) {
      this.closeLanguagePicker(true);
      return;
    }

    const popover = document.createElement("div");
    popover.role = "dialog";
    popover.ariaLabel = "Code language";
    popover.className =
      "editor-code-block-language-popover editor-code-block__language-dialog absolute left-0 top-8 z-50 w-64 rounded-md border border-[var(--border-color)] bg-[var(--bg-primary)] p-2 shadow-xl";

    const label = document.createElement("label");
    label.className =
      "editor-code-block__search-label flex h-8 items-center gap-2 rounded border border-[var(--border-color)] px-2 text-[var(--text-muted)]";
    label.appendChild(
      createIconSvg("m21 21-4.3-4.3 M10 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16"),
    );

    const input = document.createElement("input");
    input.type = "search";
    input.ariaLabel = "Search code language";
    input.className =
      "min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]";
    input.placeholder = "Search language";
    label.appendChild(input);

    const options = document.createElement("div");
    options.role = "listbox";
    options.ariaLabel = "Code language options";
    options.className =
      "editor-code-block__language-options mt-2 max-h-64 overflow-y-auto";
    options.id = "editor-code-languages-" + ++languageListSequence;
    input.role = "combobox";
    input.ariaAutoComplete = "list";
    input.ariaExpanded = "true";
    input.setAttribute("aria-controls", options.id);

    popover.append(label, options);
    parent.appendChild(popover);
    this.popover = popover;
    this.trackLanguageLayout(popover);
    this.languageButton.ariaExpanded = "true";
    let activeIndex = -1;
    let buttons = this.renderLanguageOptions(options, "");
    // 焦点始终留在搜索框，仅在列表内部滚动，避免方向键带动整篇文档。
    const highlight = (index: number) => {
      buttons[activeIndex]?.removeAttribute("data-active");
      activeIndex = index;
      const button = buttons[index];
      if (!button) {
        input.removeAttribute("aria-activedescendant");
        return;
      }
      button.dataset.active = "true";
      input.setAttribute("aria-activedescendant", button.id);
      const row = button.getBoundingClientRect();
      const viewport = options.getBoundingClientRect();
      if (row.top < viewport.top) options.scrollTop += row.top - viewport.top;
      else if (row.bottom > viewport.bottom)
        options.scrollTop += row.bottom - viewport.bottom;
    };

    popover.dataset.closeListener = "true";
    document.addEventListener(
      "pointerdown",
      this.closeLanguagePickerOnPointerDown,
    );

    // 搜索框需要原生鼠标选区，点选候选项时才阻止焦点提前离开。
    popover.addEventListener("mousedown", (event) => {
      if (label.contains(event.target as Node))
        stopCodeMirrorBubbleEvent(event);
      else stopCodeMirrorControlEvent(event);
    });
    popover.addEventListener("focusout", (event) => {
      if (
        event.relatedTarget instanceof Node &&
        popover.contains(event.relatedTarget)
      )
        return;
      this.closeLanguagePicker();
    });
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        stopCodeMirrorControlEvent(event);
        this.closeLanguagePicker(true);
      } else if (event.key === "Enter") {
        stopCodeMirrorControlEvent(event);
        buttons[activeIndex]?.click();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        stopCodeMirrorControlEvent(event);
        if (!buttons.length) return;
        const next =
          event.key === "ArrowDown"
            ? activeIndex + 1
            : activeIndex <= 0
              ? buttons.length - 1
              : activeIndex - 1;
        highlight(next % buttons.length);
      }
    });
    input.addEventListener("input", () => {
      buttons = this.renderLanguageOptions(options, input.value);
      options.scrollTop = 0;
      const query = input.value.trim();
      const exact = query ? findCodeBlockLanguage(query) : undefined;
      const match = buttons.findIndex(
        (button) => button.dataset.language === exact?.id,
      );
      highlight(query && buttons.length ? Math.max(0, match) : -1);
    });
    input.focus({ preventScroll: true });
  }

  private trackLanguageLayout(popover: HTMLElement) {
    const pane = this.dom.closest<HTMLElement>(
      ".editor-rich-scroll, .quick-editor-window__scroll",
    );
    if (!pane) return;
    const align = () => {
      // 分屏会裁掉越过滚动容器的菜单。保留 8px 边距，在下方空间不足时向上展开。
      const bounds = pane.getBoundingClientRect();
      const trigger = this.languageButton.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const above = trigger.top - bounds.top - 12;
      const below = bounds.bottom - trigger.bottom - 12;
      const flip = below < 320 && above > below;
      popover.style.maxWidth = Math.max(0, bounds.width - 16) + "px";
      popover.style.maxHeight = Math.max(0, flip ? above : below) + "px";
      popover.style.top = flip ? "auto" : trigger.height + 4 + "px";
      popover.style.bottom = flip ? "4px" : "auto";
      const left = Math.max(
        bounds.left + 8,
        Math.min(trigger.left, bounds.right - popover.offsetWidth - 8),
      );
      popover.style.left = left - trigger.left + "px";
    };
    align();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(align);
    observer?.observe(pane);
    pane.addEventListener("scroll", align);
    this.releaseLanguageLayout = () => {
      observer?.disconnect();
      pane.removeEventListener("scroll", align);
    };
  }

  private closeLanguagePicker(restoreFocus = false) {
    this.releaseLanguageLayout?.();
    this.releaseLanguageLayout = undefined;
    document.removeEventListener(
      "pointerdown",
      this.closeLanguagePickerOnPointerDown,
    );
    const popover = this.popover;
    this.popover = null;
    popover?.remove();
    this.languageButton.ariaExpanded = "false";
    if (restoreFocus) this.languageButton.focus({ preventScroll: true });
  }

  private renderLanguageOptions(host: HTMLElement, query: string) {
    host.textContent = "";
    const languages =
      query.trim().length > 0
        ? searchCodeBlockLanguages(query)
        : CODE_BLOCK_LANGUAGE_OPTIONS;

    if (languages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "editor-code-block-language-empty";
      empty.textContent = "No languages found";
      host.appendChild(empty);
      return [];
    }

    return languages.map((language) => {
      const option = document.createElement("button");
      option.type = "button";
      option.role = "option";
      option.id = host.id + "-" + language.id;
      option.tabIndex = -1;
      option.dataset.language = language.id;
      option.ariaSelected = String(language.id === this.language);
      option.className =
        "editor-code-block__language-option flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--button-hover-bg)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent-color)]";
      option.textContent = language.label;
      option.addEventListener("click", (event) => {
        stopCodeMirrorControlEvent(event);
        this.setLanguage(language.id);
        this.closeLanguagePicker(true);
      });
      host.appendChild(option);
      return option;
    });
  }
}

export function createEditorCodeBlockNodeView(
  this: CodeBlockRenderContext,
  block: Block,
  editor: BlockNoteEditor,
) {
  const { props, renderType } = this;
  if (renderType === "dom") {
    // 剪贴板序列化需要静态正文节点；创建 CodeMirror 会丢失 contentDOM，导致 Markdown 粘贴解析失败。
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    pre.appendChild(code);
    return { dom: pre, contentDOM: code };
  }

  return new EditorCodeBlockNodeView({
    block,
    editor,
    props,
  });
}

export function createEditorCodeBlockExternalHTML(block: Block) {
  return createExternalCodeBlockHtml(block);
}
