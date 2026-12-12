import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FindWidget } from "./find-widget";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FindWidget", () => {
  it("portals an anchored widget outside a translucent ancestor", () => {
    const translucentRoot = document.createElement("div");
    translucentRoot.style.opacity = "0.6";
    const anchor = document.createElement("div");
    translucentRoot.append(anchor);
    document.body.append(translucentRoot);
    let resizeCallback: ResizeObserverCallback | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeCallback = callback;
        }

        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1200);
    const bounds = vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue({
      x: 200,
      y: 100,
      top: 100,
      right: 1100,
      bottom: 700,
      left: 200,
      width: 900,
      height: 600,
      toJSON: () => ({}),
    });

    render(
      <FindWidget
        isOpen
        focusRequestKey={1}
        isReplaceOpen={false}
        query="note"
        replacement=""
        activeIndex={0}
        matchCount={1}
        options={{}}
        portalAnchor={anchor}
        onQueryChange={vi.fn()}
        onReplacementChange={vi.fn()}
        onStep={vi.fn()}
        onClose={vi.fn()}
        onToggleReplace={vi.fn()}
        onOptionsChange={vi.fn()}
        onReplaceCurrent={vi.fn()}
        onReplaceAll={vi.fn()}
        onSelectAllMatches={vi.fn()}
        onUndoReplace={vi.fn()}
      />,
      { container: anchor },
    );

    const widget = screen.getByRole("search", {
      name: "文件内搜索与替换",
    });
    expect(translucentRoot).not.toContainElement(widget);
    expect(widget).toHaveClass("fixed");
    expect(widget).toHaveStyle({
      top: "108px",
      right: "108px",
      maxWidth: "884px",
      maxHeight: "584px",
    });

    bounds.mockReturnValue({
      x: 400,
      y: 120,
      top: 120,
      right: 1150,
      bottom: 700,
      left: 400,
      width: 750,
      height: 580,
      toJSON: () => ({}),
    });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
    });
    expect(widget).toHaveStyle({
      top: "128px",
      right: "58px",
      maxWidth: "734px",
      maxHeight: "564px",
    });
    bounds.mockReturnValue(new DOMRect(400, 120, 220, 105));
    act(() => resizeCallback?.([], {} as ResizeObserver));
    expect(widget).toHaveStyle({
      maxWidth: "204px",
      maxHeight: "89px",
      right: "588px",
    });
    expect(screen.getByRole("textbox", { name: "查找" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("1/1");
    expect(screen.getByRole("button", { name: "展开替换" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("navigates matches and exposes replace actions", async () => {
    const user = userEvent.setup();
    const onStep = vi.fn();
    const onToggleReplace = vi.fn();
    const onReplaceCurrent = vi.fn();
    const onReplaceAll = vi.fn();
    const onSelectAllMatches = vi.fn();
    const onUndoReplace = vi.fn();

    const { rerender } = render(
      <FindWidget
        isOpen
        focusRequestKey={1}
        isReplaceOpen={false}
        query="note"
        replacement=""
        activeIndex={1}
        matchCount={3}
        options={{}}
        onQueryChange={vi.fn()}
        onReplacementChange={vi.fn()}
        onStep={onStep}
        onClose={vi.fn()}
        onToggleReplace={onToggleReplace}
        onOptionsChange={vi.fn()}
        onReplaceCurrent={onReplaceCurrent}
        onReplaceAll={onReplaceAll}
        onSelectAllMatches={onSelectAllMatches}
        onUndoReplace={onUndoReplace}
      />,
    );

    expect(screen.getByText("2/3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下一个匹配" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "全选匹配" }),
    ).not.toHaveAttribute("data-tooltip");
    expect(screen.getByRole("button", { name: "关闭搜索" })).toBeEnabled();

    const searchInput = screen.getByPlaceholderText("查找");
    await user.click(searchInput);
    await user.keyboard("{Enter}");
    expect(onStep).toHaveBeenLastCalledWith(1);

    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(onStep).toHaveBeenLastCalledWith(-1);

    await user.keyboard("{Meta>}z{/Meta}");
    expect(onUndoReplace).toHaveBeenCalled();
    onUndoReplace.mockClear();
    await user.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
    await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await user.keyboard("{Meta>}{Alt>}z{/Alt}{/Meta}");
    fireEvent.keyDown(searchInput, {
      key: "z",
      ctrlKey: true,
      isComposing: true,
    });
    fireEvent.keyDown(searchInput, { key: "z", ctrlKey: true, keyCode: 229 });
    expect(onUndoReplace).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "全选匹配" }));
    expect(onSelectAllMatches).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "展开替换" }));
    expect(onToggleReplace).toHaveBeenCalled();
    rerender(
      <FindWidget
        isOpen
        focusRequestKey={1}
        isReplaceOpen
        query="note"
        replacement=""
        activeIndex={1}
        matchCount={3}
        options={{}}
        onQueryChange={vi.fn()}
        onReplacementChange={vi.fn()}
        onStep={onStep}
        onClose={vi.fn()}
        onToggleReplace={onToggleReplace}
        onOptionsChange={vi.fn()}
        onReplaceCurrent={onReplaceCurrent}
        onReplaceAll={onReplaceAll}
        onSelectAllMatches={onSelectAllMatches}
        onUndoReplace={onUndoReplace}
      />,
    );

    await user.click(screen.getByRole("button", { name: "替换当前匹配" }));
    expect(onReplaceCurrent).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "替换全部匹配" }));
    expect(onReplaceAll).toHaveBeenCalled();
    const replacement = screen.getByPlaceholderText("替换");
    fireEvent.change(replacement, { target: { value: "just typed" } });
    expect(fireEvent.keyDown(replacement, { metaKey: true, key: "z" })).toBe(
      true,
    );
    fireEvent.change(searchInput, { target: { value: "edited search" } });
    expect(fireEvent.keyDown(searchInput, { ctrlKey: true, key: "z" })).toBe(
      true,
    );
    expect(onUndoReplace).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "替换当前匹配" }));
    expect(fireEvent.keyDown(replacement, { metaKey: true, key: "z" })).toBe(
      false,
    );
    expect(onUndoReplace).toHaveBeenCalledTimes(1);
  });
});
