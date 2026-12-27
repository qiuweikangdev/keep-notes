import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const stylesheet = readFileSync(
  resolve(process.cwd(), "src/renderer/src/styles/blocknote-overrides.css"),
  "utf8",
);

function getRule(selector: string) {
  const escapedSelector = selector
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  const matches = Array.from(
    stylesheet.matchAll(
      new RegExp(`(?:^|\\n)${escapedSelector}\\s*\\{([\\s\\S]*?)\\n\\}`, "g"),
    ),
  );
  return matches.at(-1)?.[1];
}

describe("blocknote overrides stylesheet", () => {
  it("uses Inter with explicit CJK fallbacks for light rich text", () => {
    expect(stylesheet).toMatch(
      /\.light\s+:is\(\.bn-editor,\s*\.bn-editor-preview\)\s*\{[\s\S]*font-family:\s*var\(--font-editor-light\) !important;[\s\S]*font-kerning:\s*normal;/,
    );
  });

  it("inherits theme-specific code surfaces while preserving scheme syntax colors", () => {
    expect(getRule('.bn-root[data-color-scheme="light"]')).not.toMatch(
      /--editor-code-block-bg:/,
    );
    expect(getRule('.bn-root[data-color-scheme="dark"]')).not.toMatch(
      /--editor-code-block-bg:/,
    );
    expect(getRule('.bn-root[data-color-scheme="light"]')).toMatch(
      /--editor-code-token-keyword:\s*#a626a4;/,
    );
    expect(getRule('.bn-root[data-color-scheme="light"]')).toMatch(
      /--editor-code-token-string:\s*#50a14f;/,
    );
    expect(getRule('.bn-root[data-color-scheme="dark"]')).toMatch(
      /--editor-code-token-keyword:\s*#c678dd;/,
    );
    expect(getRule('.bn-root[data-color-scheme="dark"]')).toMatch(
      /--editor-code-token-string:\s*#98c379;/,
    );
  });

  it("uses the shared neutral selection hierarchy for editor menus", () => {
    expect(getRule('.bn-root[data-color-scheme="light"]')).toMatch(
      /--bn-colors-selected-background:\s*var\(--selection-row-selected\);/,
    );
    expect(
      getRule('.editor-code-block__language-option[aria-selected="true"]'),
    ).toMatch(/background:\s*var\(--selection-row-selected\);/);
    expect(getRule(".bn-suggestion-menu-item:hover")).toMatch(
      /background-color:\s*var\(--selection-row-hover\) !important;/,
    );
    expect(getRule(".bn-suggestion-menu-item-selected")).toMatch(
      /background-color:\s*var\(--selection-row-selected\) !important;/,
    );
  });

  it("keeps rich editor content anchored to the panel left edge", () => {
    const editorRule = getRule(":is(.bn-editor, .bn-editor-preview)");

    expect(editorRule).toBeDefined();
    expect(editorRule).toMatch(/width:\s*100%;/);
    expect(editorRule).toMatch(/margin:\s*0;/);
    expect(editorRule).toMatch(/padding-top:\s*20px;/);
    expect(editorRule).toMatch(
      /--rich-gutter:\s*clamp\(\s*12px,\s*50% - 160px,\s*max\(72px,\s*var\(--editor-padding,\s*72px\)\)\s*\);/,
    );
    expect(editorRule).toContain(
      "padding-inline-start: min(45%, max(72px, var(--rich-gutter)))",
    );
    expect(editorRule).toContain("padding-inline-end: var(--rich-gutter)");
    expect(getRule(".rich-virtual-preview .bn-editor-preview")).not.toContain(
      "padding-inline",
    );
    expect(editorRule).not.toMatch(/margin:\s*0 auto/);
    expect(editorRule).not.toMatch(/max-width:/);
  });

  it("disables native selection while a guarded rich-text drag is active", () => {
    const dragLockRule = getRule("html.rich-editor-selection-drag-locked *");

    expect(dragLockRule).toMatch(/-webkit-user-select:\s*none !important;/);
    expect(dragLockRule).toMatch(/user-select:\s*none !important;/);
  });

  it("keeps punctuation glyphs identical between live and preview renderers", () => {
    const editorRule = getRule(":is(.bn-editor, .bn-editor-preview)");

    expect(editorRule).toMatch(/font-variant-ligatures:\s*none;/);
    expect(editorRule).toMatch(/"liga"\s+0/);
    expect(editorRule).toMatch(/"clig"\s+0/);
    expect(editorRule).toMatch(/"calt"\s+0/);
  });

  it("keeps long inline content within the pane width", () => {
    const inlineContentRule = getRule(
      ":is(.bn-editor, .bn-editor-preview) .bn-inline-content",
    );

    expect(inlineContentRule).toBeDefined();
    expect(inlineContentRule).toMatch(/min-width:\s*0;/);
    expect(inlineContentRule).toMatch(/overflow-wrap:\s*anywhere;/);
  });

  it("uses high-contrast rich-text links only in dark color schemes", () => {
    const darkSchemeRule = getRule('.bn-root[data-color-scheme="dark"]');
    const lightSchemeRule = getRule('.bn-root[data-color-scheme="light"]');
    const darkLinkRule = getRule(
      '.bn-root[data-color-scheme="dark"] :is(.bn-editor, .bn-editor-preview) a',
    );
    const darkLinkHoverRule = getRule(
      '.bn-root[data-color-scheme="dark"] :is(.bn-editor, .bn-editor-preview) a:hover',
    );

    expect(darkSchemeRule).toMatch(/--editor-rich-link:\s*#79c0ff;/);
    expect(darkSchemeRule).toMatch(/--editor-rich-link-hover:\s*#a5d6ff;/);
    expect(lightSchemeRule).not.toMatch(/--editor-rich-link:/);
    expect(darkLinkRule).toMatch(
      /color:\s*var\(--editor-rich-link\) !important;/,
    );
    expect(darkLinkRule).toMatch(/text-decoration-color:\s*currentColor;/);
    expect(darkLinkRule).toMatch(/text-decoration-thickness:\s*1\.5px;/);
    expect(darkLinkHoverRule).toMatch(
      /color:\s*var\(--editor-rich-link-hover\) !important;/,
    );
  });

  it("keeps live rich blocks fully laid out for editable caret hit testing", () => {
    expect(
      getRule(
        "[data-rich-document-surface] .bn-editor > .bn-block-group > .bn-block-outer",
      ),
    ).toBeUndefined();
  });

  it("skips offscreen overscan blocks in virtual rich previews", () => {
    const previewBlockRule = getRule(".rich-virtual-preview__block");

    expect(previewBlockRule).toBeDefined();
    expect(previewBlockRule).toMatch(/content-visibility:\s*auto;/);
    expect(previewBlockRule).toMatch(
      /contain-intrinsic-block-size:\s*auto 64px;/,
    );
  });

  it("normalizes checklist layout and checkbox size", () => {
    expect(stylesheet).toMatch(
      /\.bn-block-content\[data-content-type="checkListItem"\] > div:has\(> input\)\s*\{[\s\S]*align-items:\s*center;/,
    );
    expect(stylesheet).toMatch(
      /\.bn-block-content\[data-content-type="checkListItem"\] > div > input\s*\{[\s\S]*width:\s*18px;/,
    );
    expect(stylesheet).toMatch(
      /\.bn-block-content\[data-content-type="checkListItem"\] > div > input\s*\{[\s\S]*height:\s*18px;/,
    );
    expect(stylesheet).toMatch(
      /\.bn-block-content\[data-content-type="checkListItem"\] > div > input\s*\{[\s\S]*border-radius:\s*4px;/,
    );
    expect(stylesheet).toMatch(
      /\.bn-block-content\[data-content-type="checkListItem"\]\[data-checked="true"\]\s+\.bn-inline-content\s*\{[\s\S]*color:\s*var\(--text-muted\);[\s\S]*text-decoration:\s*line-through;/,
    );
  });

  it("renders quotes as a left rule instead of a bordered card", () => {
    const quoteRule = getRule(
      ':is(.bn-editor, .bn-editor-preview) [data-content-type="quote"] blockquote',
    );

    expect(quoteRule).toBeDefined();
    expect(quoteRule).toMatch(
      /border-left:\s*3px solid var\(--accent-color\);/,
    );
    expect(quoteRule).toMatch(/border-radius:\s*0;/);
    expect(quoteRule).not.toMatch(/border:\s*1px solid/);
    expect(stylesheet).toMatch(
      /:is\(\.bn-editor, \.bn-editor-preview\)\s+\.bn-block-content\[data-content-type="quote"\]:has\(\s*\.ProseMirror-trailingBreak:only-child\s*\)\s*\{[\s\S]*align-items:\s*center;/,
    );
    expect(stylesheet).toMatch(
      /:is\(\.bn-editor, \.bn-editor-preview\)\s+\.bn-block-content\[data-content-type="quote"\]:has\(\s*\.ProseMirror-trailingBreak:only-child\s*\)::after\s*\{[\s\S]*align-self:\s*center;/,
    );
  });

  it("keeps quote child blocks on one continuous quote surface", () => {
    expect(stylesheet).toMatch(
      /\.bn-block-outer:has\(\s*> \.bn-block > \.bn-block-content\[data-content-type="quote"\]\s*\):has\(\s*> \.bn-block > \.bn-block-group\s*\)\s*\{[\s\S]*padding-left:\s*0\.9em;[\s\S]*border-left:\s*3px solid var\(--accent-color\);/,
    );
    expect(stylesheet).toMatch(
      /\.bn-block-outer:has\(\s*> \.bn-block > \.bn-block-content\[data-content-type="quote"\]\s*\):has\(\s*> \.bn-block > \.bn-block-group\s*\)[\s\S]*\.bn-block-content\[data-content-type="quote"\]:has\(\s*\.ProseMirror-trailingBreak:only-child\s*\)\s*\{[\s\S]*block-size:\s*0;/,
    );
  });

  it("keeps bullet lists compact and readable across nested levels", () => {
    expect(stylesheet).toMatch(
      /:is\(\.bn-editor, \.bn-editor-preview\) ul\s*\{[\s\S]*padding-left:\s*1\.25em;/,
    );
    expect(stylesheet).toMatch(
      /:is\(\.bn-editor, \.bn-editor-preview\)\s+\.bn-block-content\[data-content-type="bulletListItem"\]\s*\{[\s\S]*align-items:\s*flex-start;/,
    );
    expect(stylesheet).toMatch(
      /:is\(\.bn-editor, \.bn-editor-preview\)\s+\.bn-block-content\[data-content-type="bulletListItem"\]::before,\s*:is\(\.bn-editor, \.bn-editor-preview\) li::marker\s*\{[\s\S]*font-size:\s*1\.15em;[\s\S]*line-height:\s*1;[\s\S]*color:\s*var\(--text-muted\);/,
    );
    expect(
      getRule(
        ':is(.bn-editor, .bn-editor-preview) .bn-block-content[data-content-type="bulletListItem"]::before',
      ),
    ).toMatch(
      /content:\s*"▪\\FE0E" !important;[\s\S]*transform:\s*translateY\(0\.25em\);[\s\S]*transition:\s*none;/,
    );
    expect(
      getRule(".rich-virtual-preview .bn-editor-preview ul li::marker"),
    ).toMatch(/content:\s*"▪\\FE0E";/);
    expect(stylesheet).toMatch(
      /:is\(\.bn-editor, \.bn-editor-preview\) ul ul\s*\{[\s\S]*margin-block:\s*0\.12em;/,
    );
  });

  it("removes BlockNote indent guide lines from nested blocks", () => {
    const indentGuideRule = getRule(
      ":is(.bn-editor, .bn-editor-preview) .bn-block-group .bn-block-group > .bn-block-outer::before",
    );

    expect(indentGuideRule).toBeDefined();
    expect(indentGuideRule).toMatch(/content:\s*none !important;/);
    expect(indentGuideRule).toMatch(/border-left:\s*0 !important;/);
    expect(indentGuideRule).toMatch(/display:\s*none !important;/);
  });

  it("defines custom code block surface and floating controls", () => {
    expect(getRule('.bn-block-content[data-content-type="codeBlock"]')).toMatch(
      /width:\s*100%;/,
    );
    expect(getRule('.bn-block-content[data-content-type="codeBlock"]')).toMatch(
      /max-width:\s*100%;/,
    );
    expect(getRule('.bn-block-content[data-content-type="codeBlock"]')).toMatch(
      /overflow:\s*visible;/,
    );
    expect(getRule(".editor-code-block-shell")).toMatch(/width:\s*100%;/);
    expect(getRule(".editor-code-block-shell")).toMatch(
      /background:\s*var\(--editor-code-block-bg\);/,
    );
    expect(getRule(".editor-code-block-shell")).toMatch(/overflow:\s*visible;/);
    expect(getRule(".editor-code-block-shell")).toMatch(
      /border:\s*1px solid var\(--editor-code-block-border\);/,
    );
    expect(getRule(".editor-code-block-language-trigger")).toMatch(
      /position:\s*absolute;/,
    );
    expect(getRule(".editor-code-block-copy")).toMatch(/position:\s*absolute;/);
    expect(getRule(".editor-code-block-copy")).toMatch(/width:\s*28px;/);
    expect(getRule(".editor-code-block-copy")).toMatch(/opacity:\s*0;/);
    expect(getRule(".editor-code-block-copy")).toMatch(
      /pointer-events:\s*none;/,
    );
    expect(
      getRule(".editor-code-block-shell:hover .editor-code-block-copy"),
    ).toMatch(/opacity:\s*1;/);
    expect(
      getRule(".editor-code-block-shell:hover .editor-code-block-copy"),
    ).toMatch(/pointer-events:\s*auto;/);
    expect(getRule(".editor-code-block__body")).toMatch(
      /background:\s*var\(--editor-code-block-bg\) !important;/,
    );
    expect(getRule(".editor-code-block__code-pane")).toMatch(
      /background:\s*var\(--editor-code-block-bg\) !important;/,
    );
    expect(getRule(".editor-code-block__pre")).toMatch(
      /background:\s*var\(--editor-code-block-bg\) !important;/,
    );
    expect(getRule(".editor-code-block__content")).toMatch(
      /background:\s*var\(--editor-code-block-bg\) !important;/,
    );
    expect(getRule(".editor-code-block__blocknote-content-pre")).toMatch(
      /position:\s*absolute;/,
    );
    expect(getRule(".editor-code-block__blocknote-content-pre")).toMatch(
      /clip:\s*rect\(0 0 0 0\);/,
    );
    expect(getRule(".editor-code-block__codemirror")).toMatch(
      /min-width:\s*max-content;/,
    );
    expect(getRule(".editor-code-block__codemirror .cm-gutters")).toMatch(
      /user-select:\s*none;/,
    );
    expect(getRule(".editor-code-block__codemirror .cm-gutters")).toMatch(
      /padding-top:\s*0 !important;/,
    );
    expect(getRule(".editor-code-block__codemirror .cm-gutters")).toMatch(
      /padding-bottom:\s*0 !important;/,
    );
    expect(getRule(".editor-code-block__codemirror .cm-gutterElement")).toMatch(
      /line-height:\s*1\.6rem !important;/,
    );
    expect(
      getRule(".editor-code-block__codemirror .cm-gutterElement"),
    ).not.toMatch(/display:\s*flex;/);
    expect(
      getRule(".editor-code-block__codemirror .cm-gutterElement"),
    ).not.toMatch(/align-items:/);
    expect(
      getRule(".editor-code-block__codemirror .cm-gutterElement"),
    ).not.toMatch(/min-height:/);
    expect(
      getRule(
        ".editor-code-block__codemirror .cm-lineNumbers .cm-gutterElement",
      ),
    ).toMatch(/text-align:\s*right;/);
    expect(getRule(".editor-code-block__codemirror .cm-line")).toMatch(
      /line-height:\s*1\.6rem !important;/,
    );
    expect(
      getRule(".editor-code-block__codemirror .cm-foldPlaceholder"),
    ).toMatch(
      /background:\s*color-mix\(\s*in srgb,\s*var\(--editor-code-block-fold-bg\) 68%,\s*transparent\s*\);/,
    );
    expect(stylesheet).not.toMatch(
      /\.editor-code-block__content \.shiki\s*\{[\s\S]*color:/,
    );
    expect(stylesheet).not.toMatch(/--editor-code-token-filter/);
    expect(stylesheet).not.toMatch(/editor-code-block__fold-preview/);
    expect(stylesheet).not.toMatch(/editor-code-block__code-pane--folded/);
  });

  it("keeps the code language trigger on one line inside the code block", () => {
    expect(getRule(".editor-code-block__language-wrap")).toMatch(/flex:\s*1;/);
    expect(getRule(".editor-code-block__language-wrap")).toMatch(
      /min-width:\s*0;/,
    );
    expect(getRule(".editor-code-block__language-wrap")).toMatch(
      /margin-right:\s*36px;/,
    );
    expect(getRule(".editor-code-block-language-trigger")).toMatch(
      /max-width:\s*100%;/,
    );
    expect(getRule(".editor-code-block-language-trigger > span")).toMatch(
      /min-width:\s*0;/,
    );
    expect(getRule(".editor-code-block-language-trigger > span")).toMatch(
      /overflow:\s*hidden;/,
    );
    expect(getRule(".editor-code-block-language-trigger > span")).toMatch(
      /text-overflow:\s*ellipsis;/,
    );
    expect(getRule(".editor-code-block-language-trigger > span")).toMatch(
      /white-space:\s*nowrap;/,
    );
    expect(getRule(".editor-code-block-language-trigger > svg")).toMatch(
      /flex-shrink:\s*0;/,
    );
  });

  it("pins every plain code block to the default color at regular weight", () => {
    const plainCodeRule = getRule(
      `:is(
        .editor-code-block-shell[data-highlight-mode="plain"]
          .editor-code-block__codemirror
          .cm-content,
        .editor-code-block-shell
          .editor-code-block__codemirror
          .cm-content:not(:has(.cm-line > span:not(.cm-foldPlaceholder)))
      )`,
    );

    expect(plainCodeRule).toBeDefined();
    expect(plainCodeRule).toMatch(/color:\s*var\(--editor-code-block-text\);/);
    expect(plainCodeRule).toMatch(
      /font-family:\s*"PingFang SC",\s*"Microsoft YaHei UI",\s*"Noto Sans CJK SC",\s*system-ui,\s*sans-serif !important;/,
    );
    expect(plainCodeRule).toMatch(/font-weight:\s*400 !important;/);
    expect(stylesheet).not.toMatch(/--editor-code-plain-text/);
  });

  it("styles inline code marks inside rich editor text blocks", () => {
    const inlineCodeRule = getRule(
      ":is(.bn-editor, .bn-editor-preview) code:not(.editor-code-block__content)",
    );

    expect(inlineCodeRule).toBeDefined();
    expect(inlineCodeRule).toMatch(
      /background-color:\s*var\(--bg-tertiary\) !important;/,
    );
    expect(inlineCodeRule).toMatch(
      /color:\s*var\(--accent-color\) !important;/,
    );
    expect(inlineCodeRule).toMatch(/padding:\s*0\.15em 4px !important;/);
    expect(inlineCodeRule).toMatch(/border-radius:\s*4px !important;/);
    expect(inlineCodeRule).toMatch(/font-family:\s*inherit !important;/);
    expect(inlineCodeRule).toMatch(/font-size:\s*inherit !important;/);
    expect(inlineCodeRule).toMatch(/font-weight:\s*400 !important;/);
    expect(inlineCodeRule).toMatch(/cursor:\s*text;/);
    expect(stylesheet).not.toMatch(/editor-inline-code__latin-content/);
  });

  it("scopes the neutral inline code treatment to the minimal theme", () => {
    const minimalInlineCodeRule = getRule(
      ".minimal :is(.bn-editor, .bn-editor-preview) code:not(.editor-code-block__content)",
    );
    expect(minimalInlineCodeRule).toBeDefined();
    expect(minimalInlineCodeRule).toMatch(
      /background-color:\s*var\(--bg-secondary\) !important;/,
    );
    expect(minimalInlineCodeRule).toMatch(
      /color:\s*var\(--text-primary\) !important;/,
    );
    expect(minimalInlineCodeRule).toMatch(
      /padding:\s*0\.2em 0\.4em !important;/,
    );
    expect(minimalInlineCodeRule).toMatch(/border-radius:\s*5px !important;/);
    expect(minimalInlineCodeRule).toMatch(/font-size:\s*0\.9em !important;/);
  });

  it("uses widget-only Vditor-style markers with stable selection carets", () => {
    const markerWidgetRule = getRule(
      ".bn-editor .editor-inline-code__editing-marker",
    );
    expect(markerWidgetRule).toMatch(/display:\s*inline-block;/);
    expect(markerWidgetRule).toMatch(
      /color:\s*var\(--text-primary\) !important;/,
    );
    expect(markerWidgetRule).toMatch(/background:\s*transparent !important;/);
    expect(markerWidgetRule).toMatch(/pointer-events:\s*auto;/);
    expect(stylesheet).not.toMatch(/content:\s*"`";/);

    const composingMarkerRule = getRule(
      ".bn-editor.editor-inline-code--composing :is( .editor-inline-code__editing-caret, .editor-inline-code__editing-trailing-caret )",
    );
    expect(composingMarkerRule).toMatch(/display:\s*none !important;/);

    const editingCodeRule = getRule(
      ".bn-editor code:not(.editor-code-block__content):has( .editor-inline-code__editing-content )",
    );
    expect(editingCodeRule).not.toMatch(/margin-inline:/);
    expect(editingCodeRule).toMatch(/padding-inline:\s*0 !important;/);
    expect(editingCodeRule).toMatch(/border-radius:\s*0 !important;/);
    expect(editingCodeRule).toMatch(/font-weight:\s*400 !important;/);
    expect(editingCodeRule).toMatch(/caret-color:\s*transparent !important;/);

    const editingCaretHostRule = getRule(
      ".bn-editor:has(.editor-inline-code__editing-content)",
    );
    expect(editingCaretHostRule).toMatch(
      /caret-color:\s*transparent !important;/,
    );

    const firstFragmentRule = getRule(
      ".bn-editor code:not(.editor-code-block__content):has( .editor-inline-code__editing-start )",
    );
    expect(firstFragmentRule).toMatch(/padding-left:\s*4px !important;/);
    expect(firstFragmentRule).toMatch(
      /border-top-left-radius:\s*4px !important;/,
    );

    const lastFragmentRule = getRule(
      ".bn-editor code:not(.editor-code-block__content):has(.editor-inline-code__editing-end)",
    );
    expect(lastFragmentRule).toMatch(/padding-right:\s*4px !important;/);
    expect(lastFragmentRule).toMatch(
      /border-top-right-radius:\s*4px !important;/,
    );

    const editingContentRule = getRule(
      ".bn-editor code:not(.editor-code-block__content) .editor-inline-code__editing-content",
    );
    expect(editingContentRule).toMatch(/color:\s*inherit !important;/);
    expect(editingContentRule).toMatch(
      /-webkit-text-fill-color:\s*currentColor !important;/,
    );
    expect(editingContentRule).toMatch(/font-weight:\s*inherit !important;/);
    expect(editingContentRule).toMatch(
      /caret-color:\s*transparent !important;/,
    );
    expect(editingContentRule).not.toMatch(/background-color:/);
    expect(editingContentRule).not.toMatch(/padding:/);

    const editingCaretRule = getRule(
      ".bn-editor .editor-inline-code__editing-caret",
    );
    expect(editingCaretRule).toMatch(/display:\s*inline-block;/);
    expect(editingCaretRule).toMatch(/width:\s*2px;/);
    expect(editingCaretRule).toMatch(
      /background-color:\s*var\(--accent-color\);/,
    );
    expect(editingCaretRule).toMatch(/pointer-events:\s*none;/);
    expect(stylesheet).not.toMatch(/editor-inline-code-caret-blink/);
    expect(stylesheet).not.toMatch(/editor-inline-code__editing-caret-anchor/);
    expect(stylesheet).not.toMatch(
      /editor-inline-code__editing-opening-boundary/,
    );

    const trailingCaretRule = getRule(
      ".bn-editor .editor-inline-code__editing-trailing-caret",
    );
    expect(trailingCaretRule).toMatch(/display:\s*inline-block;/);
    expect(trailingCaretRule).toMatch(/width:\s*2px;/);
    expect(trailingCaretRule).toMatch(
      /background-color:\s*var\(--accent-color\);/,
    );

    const nativeSelectionRule = getRule(
      ":is(.bn-editor, .bn-editor-preview) ::selection",
    );
    expect(nativeSelectionRule).toMatch(
      /background-color:\s*var\(--accent-color\) !important;/,
    );
    expect(nativeSelectionRule).toMatch(/color:\s*#ffffff !important;/);

    expect(stylesheet).not.toMatch(
      /editor-inline-code__(marker|closing-boundary|outside-caret-gap|editing-caret-before|editing-caret-after)/,
    );
  });

  it("polishes the custom language search popover", () => {
    const popoverRule = getRule(".editor-code-block-language-popover");

    expect(popoverRule).toBeDefined();
    expect(popoverRule).toMatch(
      /background:\s*var\(--editor-code-block-popover-bg\);/,
    );
    expect(popoverRule).toMatch(/border-radius:\s*10px;/);
    expect(popoverRule).toMatch(/pointer-events:\s*auto;/);
    expect(popoverRule).toMatch(
      /box-shadow:\s*var\(--editor-code-block-popover-shadow\);/,
    );
    expect(stylesheet).toMatch(
      /\.editor-code-block-language-popover input\[type="search"\]\s*\{[\s\S]*background:\s*transparent !important;/,
    );
    expect(stylesheet).toMatch(
      /\.editor-code-block-language-popover input\[type="search"\]\s*\{[\s\S]*outline:\s*none !important;/,
    );
    expect(stylesheet).toMatch(
      /\.editor-code-block__language-option:hover\s*\{[\s\S]*background:\s*var\(--selection-row-hover\);/,
    );
    expect(stylesheet).toMatch(
      /\.editor-code-block__language-option\[aria-selected="true"\]\s*\{[\s\S]*background:\s*var\(--selection-row-selected\);/,
    );
    expect(stylesheet).toMatch(
      /\.editor-code-block-language-empty\s*\{[\s\S]*text-align:\s*center;/,
    );
  });

  it("raises an open code language popover above adjacent code blocks", () => {
    expect(stylesheet).toMatch(
      /\.bn-block-content\[data-content-type="codeBlock"\]:has\(\s*\.editor-code-block-language-popover\s*\)\s*\{[\s\S]*position:\s*relative;/,
    );
    expect(stylesheet).toMatch(
      /\.bn-block-content\[data-content-type="codeBlock"\]:has\(\s*\.editor-code-block-language-popover\s*\)\s*\{[\s\S]*z-index:\s*20;/,
    );
    expect(
      getRule(
        ".editor-code-block__toolbar:has(.editor-code-block-language-popover)",
      ),
    ).toMatch(/z-index:\s*60;/);
  });

  it("keeps the code block copy action hidden until hover", () => {
    expect(getRule(".editor-code-block-copy")).toMatch(/opacity:\s*0;/);
    expect(
      getRule(".editor-code-block-shell:hover .editor-code-block-copy"),
    ).toMatch(/opacity:\s*1;/);
    expect(stylesheet).not.toMatch(
      /\.editor-code-block-shell:focus-within \.editor-code-block-copy/,
    );
  });

  it("keeps CodeMirror selection color consistent with rich text selection", () => {
    expect(
      getRule(
        ".editor-code-block__codemirror .cm-editor.cm-focused .cm-selectionBackground",
      ),
    ).toMatch(/background-color:\s*var\(--accent-color\) !important;/);
    expect(
      getRule(
        ".editor-code-block__codemirror .cm-editor:not(.cm-focused) .cm-selectionBackground",
      ),
    ).toMatch(/background-color:\s*transparent !important;/);
    expect(
      getRule(".editor-code-block__codemirror .cm-content ::selection"),
    ).toMatch(/background-color:\s*var\(--accent-color\) !important;/);
  });

  it("shows the CodeMirror cursor whenever the editor is focused", () => {
    const cursorRule = getRule(
      ".editor-code-block__codemirror .cm-editor.cm-focused .cm-cursor",
    );

    expect(cursorRule).toMatch(
      /border-left-color:\s*var\(--editor-code-block-cursor\) !important;/,
    );
    expect(cursorRule).toMatch(/border-left-style:\s*solid !important;/);
    expect(cursorRule).toMatch(
      /border-left-width:\s*var\(--editor-code-block-cursor-width, 2px\) !important;/,
    );
    expect(
      getRule(
        ".editor-code-block__codemirror .cm-editor:not(.cm-focused) .cm-cursor",
      ),
    ).toMatch(/border-left-color:\s*transparent !important;/);
  });

  it("draws a fallback cursor while an empty CodeMirror document has no cursor layer", () => {
    const cursorRule = getRule(
      ".editor-code-block__codemirror .cm-editor.cm-focused:not(:has(.cm-cursor-primary)) .cm-content > .cm-line:only-child:has(> br:only-child)::before",
    );

    expect(cursorRule).toMatch(/content:\s*"";/);
    expect(cursorRule).toMatch(/position:\s*absolute;/);
    expect(cursorRule).toMatch(
      /border-left:\s*var\(--editor-code-block-cursor-width, 2px\) solid\s+var\(--editor-code-block-cursor\);/,
    );
  });

  it("keeps paragraph text aligned with the block side menu", () => {
    expect(getRule('.bn-block-content[data-content-type="paragraph"]')).toMatch(
      /margin-top:\s*0;/,
    );
  });

  it("keeps heading text aligned with the block side menu", () => {
    expect(getRule(":is(.bn-editor, .bn-editor-preview) h1")).toMatch(
      /margin-top:\s*0;/,
    );
    expect(getRule(":is(.bn-editor, .bn-editor-preview) h2")).toMatch(
      /margin-top:\s*0;/,
    );
    expect(getRule(":is(.bn-editor, .bn-editor-preview) h3")).toMatch(
      /margin-top:\s*0;/,
    );
  });

  it("aligns the code block side menu with the code block header row", () => {
    expect(getRule('.bn-side-menu[data-block-type="codeBlock"]')).toMatch(
      /display:\s*flex;/,
    );
    expect(getRule('.bn-side-menu[data-block-type="codeBlock"]')).toMatch(
      /height:\s*72px;/,
    );
    expect(getRule('.bn-side-menu[data-block-type="codeBlock"]')).toMatch(
      /align-items:\s*center;/,
    );
    expect(getRule('.bn-side-menu[data-block-type="codeBlock"]')).toMatch(
      /pointer-events:\s*none;/,
    );
    expect(
      getRule(
        '.bn-side-menu[data-block-type="codeBlock"] .mantine-UnstyledButton-root',
      ),
    ).toMatch(/align-items:\s*center;/);
    expect(
      getRule(
        '.bn-side-menu[data-block-type="codeBlock"] .mantine-UnstyledButton-root',
      ),
    ).toMatch(/pointer-events:\s*auto;/);
  });

  it("keeps the transparent block side menu hitbox from catching text selection drags", () => {
    expect(getRule(".bn-side-menu")).toMatch(/pointer-events:\s*none;/);
    expect(getRule(".bn-side-menu .mantine-UnstyledButton-root")).toMatch(
      /pointer-events:\s*auto;/,
    );
  });

  it("aligns the quote block side menu with the quote content", () => {
    expect(getRule('.bn-side-menu[data-block-type="quote"]')).toMatch(
      /display:\s*flex;/,
    );
    expect(getRule('.bn-side-menu[data-block-type="quote"]')).toMatch(
      /height:\s*58px;/,
    );
    expect(getRule('.bn-side-menu[data-block-type="quote"]')).toMatch(
      /align-items:\s*center;/,
    );
    expect(getRule('.bn-side-menu[data-block-type="quote"]')).toMatch(
      /pointer-events:\s*none;/,
    );
    expect(
      getRule(
        '.bn-side-menu[data-block-type="quote"] .mantine-UnstyledButton-root',
      ),
    ).toMatch(/align-items:\s*center;/);
    expect(
      getRule(
        '.bn-side-menu[data-block-type="quote"] .mantine-UnstyledButton-root',
      ),
    ).toMatch(/pointer-events:\s*auto;/);
  });

  it("keeps the aligned quote parent side menu hoverable across its gap", () => {
    expect(getRule(".editor-side-menu")).toMatch(/display:\s*flex;/);
    expect(
      getRule('.editor-side-menu[data-quote-has-children="true"]'),
    ).toMatch(/padding-right:\s*16px;/);

    const quoteSideMenuRule = getRule(
      '.editor-side-menu[data-quote-has-children="true"] .bn-side-menu[data-block-type="quote"]',
    );
    expect(quoteSideMenuRule).toMatch(/height:\s*30px;/);
    expect(quoteSideMenuRule).toMatch(/margin-right:\s*0\s*!important;/);
    expect(quoteSideMenuRule).not.toMatch(/transform:/);
  });

  it("removes the default nested-block indent from direct quote children", () => {
    expect(stylesheet).toMatch(
      /\.bn-block-outer:has\(\s*> \.bn-block > \.bn-block-content\[data-content-type="quote"\]\s*\):has\(\s*> \.bn-block > \.bn-block-group\s*\)[\s\S]*> \.bn-block[\s\S]*> \.bn-block-group\s*\{[\s\S]*margin-left:\s*0;/,
    );
  });

  it("keeps the table wrapper and extend row button within the editor width", () => {
    const table = getRule(
      ':is(.bn-editor, .bn-editor-preview) [data-content-type="table"] table',
    );
    const wrapper = getRule(
      '.bn-editor-preview [data-content-type="table"] .tableWrapper',
    );
    expect(getRule(".rich-virtual-preview")).toMatch(
      /scrollbar-gutter:\s*stable;/,
    );
    expect(wrapper).toMatch(/overflow-x:\s*auto;/);
    expect(wrapper).toMatch(/max-width:\s*100%;/);
    expect(table).toMatch(/table-layout:\s*fixed;/);
    expect(table).toMatch(/width:\s*auto;/);
    expect(table).toMatch(/word-break:\s*break-word;/);
    expect(stylesheet).toMatch(
      /\.bn-mantine \.bn-extend-button-add-remove-rows\s*\{[\s\S]*width:\s*calc\(100% - 22px\);/,
    );
  });

  it("renders Markdown table cell alignment in rich text", () => {
    expect(stylesheet).toMatch(
      /\[data-content-type="table"\][\s\S]*data-text-alignment="center"[\s\S]*text-align:\s*center;/,
    );
    expect(stylesheet).toMatch(
      /\[data-content-type="table"\][\s\S]*data-text-alignment="right"[\s\S]*text-align:\s*right;/,
    );
    expect(stylesheet).toMatch(
      /\[data-content-type="table"\][\s\S]*data-text-alignment="justify"[\s\S]*text-align:\s*justify;/,
    );
  });
});
