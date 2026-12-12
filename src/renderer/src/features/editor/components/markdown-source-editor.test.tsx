import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyMarkdownHeadingShortcut,
  indentMarkdownSelection,
  MarkdownSourceEditor,
} from "./markdown-source-editor";

function ControlledSource({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return (
    <MarkdownSourceEditor
      value={value}
      onChange={setValue}
      onScrollTopChange={() => {}}
    />
  );
}

describe("MarkdownSourceEditor", () => {
  it("leaves candidate keys to the IME throughout a composition session", () => {
    render(<ControlledSource initial="输入" />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    textarea.focus();
    textarea.setSelectionRange(0, 0);
    fireEvent.compositionStart(textarea);
    expect(fireEvent.keyDown(textarea, { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(textarea, { key: "2", ctrlKey: true })).toBe(true);
    fireEvent.compositionEnd(textarea, { data: "字" });
    expect(fireEvent.keyDown(textarea, { key: "Tab", keyCode: 229 })).toBe(
      true,
    );
    expect(fireEvent.keyDown(textarea, { key: "Tab", isComposing: true })).toBe(
      true,
    );
    expect(textarea).toHaveValue("输入");
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea).toHaveValue("  输入");
  });
  it("lets Escape then Tab move focus once in either direction", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button>上一个</button>
        <ControlledSource initial="正文" />
        <button>下一个</button>
      </>,
    );
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    textarea.focus();
    await user.keyboard("{Escape}");
    await user.tab();
    expect(screen.getByRole("button", { name: "下一个" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(textarea).toHaveFocus();
    await user.keyboard("{Escape}");
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "上一个" })).toHaveFocus();
    expect(textarea).toHaveValue("正文");
    textarea.focus();
    textarea.setSelectionRange(0, 0);
    await user.tab();
    expect(textarea).toHaveFocus();
    expect(textarea).toHaveValue("  正文");
  });
  it("sends a localized native edit for undoable source shortcuts", () => {
    render(<ControlledSource initial={"首行\r\n正文\r\n尾行"} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    textarea.focus();
    const edits: Array<[string, number, number, string]> = [];
    const original = Object.getOwnPropertyDescriptor(document, "execCommand");
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: (command: string, _ui: boolean, text: string) => {
        edits.push([
          command,
          textarea.selectionStart,
          textarea.selectionEnd,
          text,
        ]);
        textarea.setRangeText(
          text,
          textarea.selectionStart,
          textarea.selectionEnd,
          "end",
        );
        fireEvent.input(textarea);
        return true;
      },
    });
    try {
      textarea.setSelectionRange(3, 3);
      fireEvent.keyDown(textarea, { key: "Tab" });
      expect(textarea.value).toBe("首行\n  正文\n尾行");
      expect(textarea.selectionStart).toBe(5);
      fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true });
      fireEvent.keyDown(textarea, { key: "2", ctrlKey: true });
      expect(textarea.value).toBe("首行\n## 正文\n尾行");
      expect(textarea.selectionStart).toBe(6);
      expect(edits).toEqual([
        ["insertText", 3, 3, "  "],
        ["delete", 3, 5, ""],
        ["insertText", 3, 3, "## "],
      ]);
      expect(fireEvent.keyDown(textarea, { key: "z", metaKey: true })).toBe(
        true,
      );
    } finally {
      if (original) Object.defineProperty(document, "execCommand", original);
      else Reflect.deleteProperty(document, "execCommand");
    }
  });
  it("keeps a blank line when outdent brings a standalone CR next to an LF", async () => {
    const user = userEvent.setup();
    const initial = "a\r \nb\r\nlast";
    render(<ControlledSource initial={initial} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    textarea.focus();
    textarea.setSelectionRange(3, 5);
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(textarea.value).toBe("a\n\nb\nlast");
    expect(
      textarea.value.slice(textarea.selectionStart, textarea.selectionEnd),
    ).toBe("\nb");
    // 首个换行补成 CRLF，第二个 LF 以及后续各行仍按原格式写盘。
    expect(indentMarkdownSelection(initial, 3, 5, true).value).toBe(
      "a\r\n\nb\r\nlast",
    );
  });

  it("keeps rapid Tab and heading edits at the intended caret before the next frame", () => {
    render(<ControlledSource initial={"ab\r\nlast"} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    textarea.focus();
    textarea.setSelectionRange(1, 1);
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.selectionStart).toBe(3);
    fireEvent.keyDown(textarea, { key: "2", metaKey: true });
    expect(textarea.value).toBe("## a  b\nlast");
    expect(textarea.selectionStart).toBe(6);
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe("## a    b\nlast");
  });

  it("preserves the active end of a backward selection across indent and outdent", () => {
    render(<ControlledSource initial={"a\nb\nc"} />);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    textarea.focus();
    textarea.setSelectionRange(0, 3, "backward");
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect([
      textarea.selectionStart,
      textarea.selectionEnd,
      textarea.selectionDirection,
    ]).toEqual([2, 7, "backward"]);
    fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true });
    expect([
      textarea.selectionStart,
      textarea.selectionEnd,
      textarea.selectionDirection,
    ]).toEqual([0, 3, "backward"]);
    expect(textarea.value).toBe("a\nb\nc");
  });

  it("does not mark the file as changed for no-op shortcuts", () => {
    const onChange = vi.fn();
    render(
      <MarkdownSourceEditor
        value="## Title"
        onChange={onChange}
        onScrollTopChange={vi.fn()}
      />,
    );
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true });
    fireEvent.keyDown(textarea, { key: "2", metaKey: true });
    expect(onChange).not.toHaveBeenCalled();
  });
  it("maps line starts including an empty first line in raw source", () => {
    expect(applyMarkdownHeadingShortcut("\nX", 0, 0, 2).nextValue).toBe(
      "## \nX",
    );
    expect(applyMarkdownHeadingShortcut("one\r\ntwo", 4, 4, 2).nextValue).toBe(
      "one\r\n## two",
    );
    expect(indentMarkdownSelection("one\r\ntwo", 4, 4, false).value).toBe(
      "one\r\n  two",
    );
  });
  it.each([
    ["- one\n- two", 0, 11, false, "  - one\n  - two", 2, 15],
    ["  - one\n  - two", 2, 15, true, "- one\n- two", 0, 11],
    ["- one\n- two", 0, 11, true, "- one\n- two", 0, 11],
    ["one\ntwo", 0, 4, false, "  one\ntwo", 2, 6],
    ["\tone\n two", 0, 9, true, "one\ntwo", 0, 7],
    ["  one", 1, 1, true, "one", 0, 0],
  ] as const)(
    "preserves text and maps selection when indenting %j",
    (value, start, end, outdent, nextValue, nextStart, nextEnd) => {
      expect(indentMarkdownSelection(value, start, end, outdent)).toEqual({
        value: nextValue,
        start: nextStart,
        end: nextEnd,
      });
    },
  );

  it("outdents a multiline selection without replacing the selected text", () => {
    const onChange = vi.fn();
    render(
      <MarkdownSourceEditor
        value={"  - one\n  - two"}
        onChange={onChange}
        onScrollTopChange={vi.fn()}
      />,
    );
    const editor = screen.getByRole("textbox") as HTMLTextAreaElement;
    editor.setSelectionRange(0, editor.value.length);
    fireEvent.keyDown(editor, { key: "Tab", shiftKey: true });
    expect(onChange).toHaveBeenCalledWith("- one\n- two");
  });
  afterEach(() => {
    cleanup();
  });

  it("inserts two spaces when Tab is pressed", async () => {
    const onChange = vi.fn();
    render(
      <MarkdownSourceEditor
        value="ab"
        onChange={onChange}
        onScrollTopChange={vi.fn()}
      />,
    );
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Markdown 源码",
    });
    await userEvent.click(editor);
    editor.setSelectionRange(1, 1);
    await userEvent.keyboard("{Tab}");

    expect(onChange).toHaveBeenCalledWith("a  b");
  });

  it("updates the current line heading level with command/control+number", () => {
    const onChange = vi.fn();
    const { container } = render(
      <MarkdownSourceEditor
        value={"Intro\n### Existing heading\nBody"}
        onChange={onChange}
        onScrollTopChange={vi.fn()}
      />,
    );
    const editor = within(container).getByRole<HTMLTextAreaElement>("textbox", {
      name: "Markdown 源码",
    });
    editor.setSelectionRange(12, 12);

    fireEvent.keyDown(editor, { key: "2", ctrlKey: true });

    expect(onChange).toHaveBeenCalledWith("Intro\n## Existing heading\nBody");
  });

  it("keeps CRLF on typing, heading shortcuts and indentation at a line start", () => {
    const onChange = vi.fn();
    render(
      <MarkdownSourceEditor
        value={"一\r\n二\r\n三"}
        onChange={onChange}
        onScrollTopChange={vi.fn()}
      />,
    );
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox");
    editor.setSelectionRange(2, 2);
    fireEvent.keyDown(editor, { key: "2", metaKey: true });
    expect(onChange).toHaveBeenLastCalledWith("一\r\n## 二\r\n三");
    fireEvent.keyDown(editor, { key: "Tab" });
    expect(onChange).toHaveBeenLastCalledWith("一\r\n  二\r\n三");
    fireEvent.change(editor, { target: { value: "一\n二\n三\n四" } });
    expect(onChange).toHaveBeenLastCalledWith("一\r\n二\r\n三\r\n四");
  });

  it("applies editor typography settings", () => {
    render(
      <MarkdownSourceEditor
        value="# Notes"
        fontFamily='"SF Mono", monospace'
        fontSize={18}
        lineHeight={1.9}
        onChange={vi.fn()}
        onScrollTopChange={vi.fn()}
      />,
    );

    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Markdown 源码",
      }),
    ).toHaveStyle({
      paddingInline: "clamp(12px, 6%, 40px)",
      paddingBlock: "clamp(12px, 5%, 32px)",
      fontFamily: '"SF Mono", monospace',
      fontSize: "18px",
      lineHeight: "1.9",
    });
  });

  it("recreates the textarea when the reset key changes", () => {
    const { rerender } = render(
      <MarkdownSourceEditor
        value={"# A\n\nBody"}
        resetKey="a.md"
        scrollTop={320}
        onChange={vi.fn()}
        onScrollTopChange={vi.fn()}
      />,
    );
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: /Markdown/,
    });
    editor.scrollTop = 320;

    rerender(
      <MarkdownSourceEditor
        value={"# B\n\nBody"}
        resetKey="b.md"
        scrollTop={320}
        onChange={vi.fn()}
        onScrollTopChange={vi.fn()}
      />,
    );

    const nextEditor = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: /Markdown/,
    });
    expect(nextEditor).not.toBe(editor);
    expect(nextEditor).toHaveValue("# B\n\nBody");
    expect(nextEditor.scrollTop).toBe(0);
  });
});
