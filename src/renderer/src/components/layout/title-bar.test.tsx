import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TitleBar } from "./title-bar";
import {
  MAC_TITLE_BAR_HEIGHT,
  MINIMAL_TITLE_BAR_HEIGHT,
} from "@shared/title-bar";
import { CodeResult } from "@shared/types";

const testState = vi.hoisted(() => ({
  appearance: {
    showFileHistoryNavigation: true,
    showTitleBarQuickLauncher: false,
    defaultExternalOpenApp: "vscode",
  },
  treeRoot: null as { key: string; title: string } | null,
  selectedKey: null as string | null,
  detectGitRepo: vi.fn(),
  renderGitPanel: vi.fn(),
  openWithExternalApp: vi.fn(),
  setAppearance: vi.fn(),
  onOpenFloatingWindow: vi.fn(),
  onNewTab: vi.fn(),
  onModeToggle: vi.fn(),
  onSplitRight: vi.fn(),
  onSplitDown: vi.fn(),
}));

vi.mock("@/store/ui.store", () => ({
  useUIStore: () => ({
    setSettingsOpen: vi.fn(),
  }),
}));

vi.mock("@/store/editor.store", () => ({
  useEditorStore: (
    selector: (
      state: Pick<typeof testState, "appearance" | "setAppearance">,
    ) => unknown,
  ) =>
    selector({
      appearance: testState.appearance,
      setAppearance: testState.setAppearance,
    }),
}));

vi.mock("@/hooks/use-theme", () => ({
  useTheme: () => ({
    isDark: true,
    toggleTheme: vi.fn(),
  }),
}));

vi.mock("@/features/search", () => ({
  SearchModal: () => null,
}));

vi.mock("@/features/git", () => ({
  GitPanel: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) => {
    testState.renderGitPanel(isOpen);
    return isOpen ? <button onClick={onClose}>关闭 Git 面板</button> : null;
  },
}));

vi.mock("@/hooks/use-electron", () => ({
  useElectron: () => ({
    detectGitRepo: testState.detectGitRepo,
    openFile: vi.fn(),
  }),
}));

vi.mock("@/store/tree.store", () => ({
  useTreeStore: (
    selector: (
      state: Pick<typeof testState, "treeRoot" | "selectedKey">,
    ) => unknown,
  ) =>
    selector({
      treeRoot: testState.treeRoot,
      selectedKey: testState.selectedKey,
    }),
}));

describe("TitleBar", () => {
  it("defers Git until requested and lets it restore focus on close", async () => {
    testState.treeRoot = { key: "/work", title: "work" };
    testState.detectGitRepo.mockResolvedValue({
      code: CodeResult.Success,
      data: { isGitRepo: true },
    });
    render(<TitleBar collapsed={false} onToggleCollapse={vi.fn()} />);
    const trigger = await screen.findByTitle("Git 操作");
    expect(testState.renderGitPanel).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole("button", { name: "关闭 Git 面板" }),
    );
    expect(testState.renderGitPanel).toHaveBeenLastCalledWith(false);
    fireEvent.click(trigger);
    expect(testState.renderGitPanel).toHaveBeenLastCalledWith(true);
  });

  it("ignores old Git detection results and same-root tree refreshes", async () => {
    let finish!: (result: unknown) => void;
    testState.detectGitRepo.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    testState.treeRoot = { key: "/one", title: "one" };
    const view = render(
      <TitleBar collapsed={false} onToggleCollapse={vi.fn()} />,
    );
    testState.treeRoot = { key: "/two", title: "two" };
    view.rerender(<TitleBar collapsed={false} onToggleCollapse={vi.fn()} />);
    await act(async () => {
      finish({ code: CodeResult.Success, data: { isGitRepo: true } });
    });
    expect(screen.queryByTitle("Git 操作")).toBeNull();
    testState.treeRoot = { ...testState.treeRoot };
    view.rerender(<TitleBar collapsed={false} onToggleCollapse={vi.fn()} />);
    expect(testState.detectGitRepo).toHaveBeenCalledTimes(2);
  });

  it("drags from compact header whitespace without dragging interactive tabs", async () => {
    render(
      <TitleBar
        collapsed={false}
        onToggleCollapse={vi.fn()}
        compactTabs={
          <div data-testid="header-space">
            <div role="tab">note</div>
          </div>
        }
      />,
    );
    fireEvent.mouseDown(screen.getByRole("tab"), { button: 0 });
    expect(window.electronAPI.getWindowBounds).not.toHaveBeenCalled();
    const space = screen.getByTestId("header-space");
    fireEvent.mouseDown(space, { button: 0, screenX: 100, screenY: 100 });
    await waitFor(() =>
      expect(window.electronAPI.getWindowBounds).toHaveBeenCalledOnce(),
    );
    fireEvent.mouseMove(window, { screenX: 140, screenY: 125 });
    expect(window.electronAPI.moveWindow).toHaveBeenCalledWith({
      x: 40,
      y: 25,
      width: 900,
      height: 670,
    });
    fireEvent.mouseUp(window);
    fireEvent.doubleClick(space);
    expect(window.electronAPI.maximizeWindow).toHaveBeenCalledOnce();
  });
  it("merges compact tabs into the title row without search or theme toggle", () => {
    render(
      <TitleBar
        collapsed={false}
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
      />,
    );
    expect(
      within(screen.getByTestId("title-bar")).getByRole("tablist"),
    ).toBeInTheDocument();
    expect(screen.queryByText("搜索文件...")).not.toBeInTheDocument();
    expect(screen.queryByTitle("切换亮色主题")).not.toBeInTheDocument();
    expect(screen.getByTitle("设置")).toBeInTheDocument();
    expect(screen.getByTestId("title-bar")).toHaveStyle({
      height: `${MAC_TITLE_BAR_HEIGHT}px`,
    });
  });

  it("keeps the compact title bar height on non-macOS platforms", () => {
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        ...window.electronAPI,
        getPlatform: () => "win32",
      },
    });

    render(
      <TitleBar
        collapsed={false}
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
      />,
    );

    expect(screen.getByTestId("title-bar")).toHaveStyle({
      height: `${MINIMAL_TITLE_BAR_HEIGHT}px`,
    });
  });

  it("moves the minimal-layout app opener into the more menu", async () => {
    const user = userEvent.setup();
    testState.appearance = {
      ...testState.appearance,
      showTitleBarQuickLauncher: true,
    };
    testState.treeRoot = { key: "D:\\notes\\work", title: "work" };
    window.electronAPI.listExternalOpenApps = vi
      .fn()
      .mockResolvedValue([
        { id: "vscode", label: "VS Code", kind: "editor", available: true },
      ]);

    render(
      <TitleBar
        collapsed={false}
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
      />,
    );

    expect(
      screen.queryByLabelText("使用 VS Code 打开"),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    const openWithItem = await screen.findByRole("menuitem", {
      name: "打开方式",
    });
    expect(openWithItem).toBeInTheDocument();

    await user.hover(openWithItem);
    const appItem = await screen.findByRole("menuitem", { name: "VS Code" });
    fireEvent.click(appItem);

    await waitFor(() => {
      expect(testState.openWithExternalApp).toHaveBeenCalledWith(
        "D:\\notes\\work",
        "vscode",
      );
    });
  });

  it("exposes editor actions in the minimal-layout more menu", async () => {
    const user = userEvent.setup();
    const gitActions = { onDiff: vi.fn(), onRequestDiscard: vi.fn() };
    testState.appearance = {
      ...testState.appearance,
      showTitleBarQuickLauncher: true,
    };
    testState.treeRoot = { key: "D:\\notes\\work", title: "work" };
    testState.detectGitRepo.mockResolvedValue({
      code: CodeResult.Success,
      data: { isGitRepo: true },
    });
    window.electronAPI.listExternalOpenApps = vi
      .fn()
      .mockResolvedValue([
        { id: "vscode", label: "VS Code", kind: "editor", available: true },
      ]);

    render(
      <TitleBar
        collapsed={false}
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
        editorActions={{
          hasActiveTab: true,
          isSourceMode: false,
          canOpenFloatingWindow: true,
          onOpenFloatingWindow: testState.onOpenFloatingWindow,
          onNewTab: testState.onNewTab,
          onModeToggle: testState.onModeToggle,
          onSplitRight: testState.onSplitRight,
          onSplitDown: testState.onSplitDown,
          gitActions,
        }}
      />,
    );

    await waitFor(() =>
      expect(testState.detectGitRepo).toHaveBeenCalledWith("D:\\notes\\work"),
    );
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "新建标签页",
      "打开方式",
      "切换到源码模式",
      "向右拆分",
      "向下拆分",
      "Git 操作",
      "比较差异",
      "放弃更改",
      "提醒事项",
      "浮动窗口",
      "设置",
    ]);

    await user.click(
      within(menu).getByRole("menuitem", { name: "切换到源码模式" }),
    );
    expect(testState.onModeToggle).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "浮动窗口" }));
    expect(testState.onOpenFloatingWindow).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "新建标签页" }));
    expect(testState.onNewTab).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "向右拆分" }));
    expect(testState.onSplitRight).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "向下拆分" }));
    expect(testState.onSplitDown).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "比较差异" }));
    expect(gitActions.onDiff).toHaveBeenCalledOnce();
    expect(gitActions.onRequestDiscard).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    await user.click(screen.getByRole("menuitem", { name: "放弃更改" }));
    expect(gitActions.onRequestDiscard).toHaveBeenCalledOnce();
  });

  it("hides split actions without an active tab and opens a floating window", async () => {
    const user = userEvent.setup();
    const onOpenFloatingWindow = vi.fn();

    render(
      <TitleBar
        collapsed={false}
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
        editorActions={{
          hasActiveTab: false,
          isSourceMode: false,
          canOpenFloatingWindow: true,
          onOpenFloatingWindow,
          onNewTab: vi.fn(),
          onModeToggle: vi.fn(),
          onSplitRight: vi.fn(),
          onSplitDown: vi.fn(),
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["新建标签页", "提醒事项", "浮动窗口", "设置"]);
    expect(
      within(menu).queryByRole("menuitem", { name: "向右拆分" }),
    ).not.toBeInTheDocument();
    expect(
      within(menu).queryByRole("menuitem", { name: "向下拆分" }),
    ).not.toBeInTheDocument();

    await user.click(within(menu).getByRole("menuitem", { name: "浮动窗口" }));
    expect(onOpenFloatingWindow).toHaveBeenCalledOnce();
  });

  it("disables document actions while a file is loading", async () => {
    const user = userEvent.setup();

    render(
      <TitleBar
        collapsed={false}
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
        editorActions={{
          hasActiveTab: true,
          isSourceMode: true,
          isTabLoading: true,
          canOpenFloatingWindow: true,
          onOpenFloatingWindow: vi.fn(),
          onNewTab: vi.fn(),
          onModeToggle: vi.fn(),
          onSplitRight: vi.fn(),
          onSplitDown: vi.fn(),
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "更多操作" }));
    expect(
      screen.getByRole("menuitem", { name: "切换到富文本模式" }),
    ).toBeInTheDocument();
    for (const name of [
      "向右拆分",
      "向下拆分",
      "浮动窗口",
      "切换到富文本模式",
    ]) {
      expect(screen.getByRole("menuitem", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
  });

  it("shows compact-layout navigation when expanded and hides it when collapsed", () => {
    const { rerender } = render(
      <TitleBar
        collapsed
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
      />,
    );

    expect(screen.queryByTitle("没有历史记录")).not.toBeInTheDocument();
    expect(screen.queryByTitle("没有更多记录")).not.toBeInTheDocument();

    rerender(
      <TitleBar
        collapsed={false}
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
      />,
    );

    expect(screen.getByTitle("没有历史记录")).toBeInTheDocument();
    expect(screen.getByTitle("没有更多记录")).toBeInTheDocument();
    expect(screen.getByTitle("没有历史记录")).toBeDisabled();
    expect(screen.getByTitle("没有更多记录")).toBeDisabled();

    act(() => {
      window.__addFileToHistory?.("first.md");
    });
    expect(screen.getByTitle("没有历史记录")).toBeInTheDocument();
    expect(screen.getByTitle("没有更多记录")).toBeInTheDocument();
    expect(screen.getByTitle("没有历史记录")).toBeDisabled();
    expect(screen.getByTitle("没有更多记录")).toBeDisabled();

    act(() => {
      window.__addFileToHistory?.("second.md");
    });
    expect(screen.getByTitle("返回上一个文件")).toBeInTheDocument();
    expect(screen.getByTitle("没有更多记录")).toBeInTheDocument();

    rerender(
      <TitleBar
        collapsed
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
      />,
    );
    expect(screen.queryByTitle("返回上一个文件")).not.toBeInTheDocument();
    expect(screen.queryByTitle("没有更多记录")).not.toBeInTheDocument();
  });

  it("removes the collapsed compact navigation spacer after hiding history controls", () => {
    render(
      <TitleBar
        collapsed
        onToggleCollapse={vi.fn()}
        compactTabs={<div role="tablist" aria-label="编辑器标签页" />}
      />,
    );

    const navigation = screen
      .getByTestId("title-bar")
      .querySelector(".workspace-title-navigation");

    expect(navigation).toBeInTheDocument();
    expect(navigation).toHaveStyle({ width: "auto" });
    expect(navigation).toHaveStyle({ paddingRight: "8px" });
    expect(navigation?.getAttribute("style")).not.toMatch(
      /min-width:\s*(190px|112px)/,
    );
  });
  afterEach(cleanup);
  beforeEach(() => {
    testState.appearance = {
      showFileHistoryNavigation: true,
      showTitleBarQuickLauncher: false,
      defaultExternalOpenApp: "vscode",
    };
    testState.treeRoot = null;
    testState.selectedKey = null;
    testState.renderGitPanel.mockReset();
    testState.detectGitRepo.mockReset();
    testState.detectGitRepo.mockResolvedValue({
      code: CodeResult.Success,
      data: { isGitRepo: false },
    });
    testState.openWithExternalApp.mockReset();
    testState.setAppearance.mockReset();
    testState.onOpenFloatingWindow.mockReset();
    testState.onNewTab.mockReset();
    testState.onModeToggle.mockReset();
    testState.onSplitRight.mockReset();
    testState.onSplitDown.mockReset();

    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        getPlatform: () => "darwin",
        getWindowBounds: vi
          .fn()
          .mockResolvedValue({ x: 0, y: 0, width: 900, height: 670 }),
        moveWindow: vi.fn(),
        maximizeWindow: vi.fn(),
        listExternalOpenApps: vi.fn().mockResolvedValue([]),
        openWithExternalApp: testState.openWithExternalApp,
      },
    });
  });

  it("在 macOS 下保持统一的标题栏高度，并让左侧原生按钮占位撑满整行", () => {
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        getPlatform: () => "darwin",
      },
    });

    render(<TitleBar collapsed={false} onToggleCollapse={vi.fn()} />);

    expect(screen.getByTestId("title-bar")).toHaveStyle({
      height: `${MAC_TITLE_BAR_HEIGHT}px`,
    });
    expect(screen.getByTestId("mac-traffic-light-spacer")).toHaveClass(
      "h-full",
    );
  });

  it("拖动标题栏时保持拖动开始时的窗口尺寸", async () => {
    const getWindowBounds = vi.fn().mockResolvedValue({
      x: 100,
      y: 200,
      width: 900,
      height: 670,
    });
    const moveWindow = vi.fn();
    Object.assign(window.electronAPI, { getWindowBounds, moveWindow });

    render(<TitleBar collapsed={false} onToggleCollapse={vi.fn()} />);

    const titleBar = screen.getByTestId("title-bar");
    fireEvent.mouseDown(titleBar, {
      button: 0,
      screenX: 300,
      screenY: 400,
    });
    await waitFor(() => expect(getWindowBounds).toHaveBeenCalledOnce());
    fireEvent.mouseMove(window, { screenX: 320, screenY: 430 });

    expect(moveWindow).toHaveBeenCalledWith({
      x: 120,
      y: 230,
      width: 900,
      height: 670,
    });
  });

  it("标题栏应用打开器始终使用当前目录打开外部应用", async () => {
    testState.appearance = {
      ...testState.appearance,
      showTitleBarQuickLauncher: true,
    };
    testState.treeRoot = { key: "D:\\notes\\work", title: "work" };
    testState.selectedKey = "D:\\notes\\work\\daily.md";
    window.electronAPI.listExternalOpenApps = vi
      .fn()
      .mockResolvedValue([
        { id: "vscode", label: "VS Code", kind: "editor", available: true },
      ]);

    render(<TitleBar collapsed={false} onToggleCollapse={vi.fn()} />);

    const openButton = await screen.findByLabelText("使用 VS Code 打开");
    fireEvent.click(openButton);

    await waitFor(() => {
      expect(testState.openWithExternalApp).toHaveBeenCalledWith(
        "D:\\notes\\work",
        "vscode",
      );
    });
  });

  it("从标题栏搜索入口派发全局搜索事件", () => {
    const listener = vi.fn();
    window.addEventListener("open-search", listener);

    try {
      const container = document.createElement("div");
      render(<TitleBar collapsed={false} onToggleCollapse={vi.fn()} />, {
        container,
      });
      fireEvent.click(
        within(container).getByRole("button", { name: /搜索文件/ }),
      );

      expect(listener).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("open-search", listener);
    }
  });
});
