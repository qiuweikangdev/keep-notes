import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore, type EditorTab } from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";
import { useUIStore } from "@/store/ui.store";
import { CodeResult } from "@/types";
import { closeEditorTab } from "../lib/editor-tab-closing";
import { EditorTabBar } from "./editor-tab-bar";
import {
  editorSaveCoordinator,
  registerEditorChangeFlusher,
} from "../lib/editor-runtime";
import { showAppToast } from "@/lib/app-toast";

const tabMocks = vi.hoisted(() => ({
  renameItem: vi.fn(),
  detectGitRepo: vi.fn(),
  getGitStatus: vi.fn(),
  discardWorkingTreeFiles: vi.fn(),
}));
vi.mock("@/lib/app-toast", () => ({ showAppToast: vi.fn() }));

vi.mock("@/hooks/use-electron", () => ({
  useElectron: () => tabMocks,
}));
vi.mock("./editor-toolbar", () => ({
  EditorToolbar: () => <button type="button" aria-label="标签页操作" />,
}));
vi.mock("../lib/editor-tab-closing", () => ({
  closeEditorTab: vi.fn(async () => true),
}));

describe("editor tab keyboard interaction", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.setState({ layout: "classic" });
    useTreeStore.setState({ treeRoot: null });
    const tab: EditorTab = {
      id: "one",
      filePath: "/notes/one.md",
      pendingFilePath: null,
      content: "",
      wordCount: 0,
      isDirty: false,
      reloadKey: 0,
      mode: "rich",
      loadStatus: "ready",
      saveStatus: "clean",
      errorMessage: null,
      parseErrorMessage: null,
      scrollTop: 0,
    };
    useEditorStore.setState({
      activeGroupId: "group",
      panelGroups: [
        {
          id: "group",
          direction: "horizontal",
          activeTabId: "one",
          tabs: [tab, { ...tab, id: "two", filePath: "/notes/two.md" }],
        },
      ],
    });
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it("keeps draft labels distinct and stable across closing, splitting and renaming", () => {
    const state = useEditorStore.getState();
    const first = state.addTab("group");
    const second = state.addTab("group");
    const third = state.addTab("group");
    render(<EditorTabBar groupId="group" />);
    expect(screen.getByRole("tab", { name: "未命名" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "未命名 2" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "未命名 3" })).toBeInTheDocument();
    act(() => state.removeTab("group", first));
    expect(screen.getByRole("tab", { name: "未命名 2" })).toBeInTheDocument();
    act(() => state.addPanelGroup("horizontal", "group", third));
    const split = useEditorStore.getState().panelGroups[1].tabs[0];
    expect(split.temporaryTitle).toBeNull();
    expect(split.untitledLabel).toBe("未命名 3");
    act(() => state.setTabTemporaryTitle("group", second, "会议"));
    expect(screen.getByRole("tab", { name: "会议" })).toBeInTheDocument();
  });

  it("moves selection and focus with arrows, Home and End", () => {
    render(<EditorTabBar groupId="group" />);
    const [one, two] = screen.getAllByRole("tab");
    expect(one).toHaveAttribute("aria-selected", "true");
    expect(two).toHaveAttribute("tabindex", "-1");
    one.focus();
    fireEvent.keyDown(one, { key: "ArrowRight" });
    expect(two).toHaveFocus();
    expect(two).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(two, { key: "ArrowRight" });
    expect(one).toHaveFocus();
    fireEvent.keyDown(one, { key: "End" });
    expect(two).toHaveFocus();
    fireEvent.keyDown(two, { key: "Home" });
    expect(one).toHaveFocus();
    expect(useEditorStore.getState().panelGroups[0].activeTabId).toBe("one");
  });

  it("reveals externally selected long tabs and keeps their close control visible after resizing", () => {
    let resize!: () => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const longName = "项目规划文档".repeat(12) + ".md";
    useEditorStore
      .getState()
      .setTabFilePath("group", "two", "/notes/" + longName);
    render(<EditorTabBar groupId="group" />);
    const list = screen.getByRole("tablist");
    const tab = screen.getByRole("tab", { name: longName });
    let width = 240;
    Object.defineProperties(list, {
      clientWidth: { get: () => width },
      scrollWidth: { value: 400 },
    });
    vi.spyOn(list, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(30, 20, width, 35),
    );
    vi.spyOn(tab, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(230 - list.scrollLeft, 20, 200, 35),
    );
    act(() => useEditorStore.getState().setActiveTab("group", "two"));
    expect(list.scrollLeft).toBe(160);
    expect(tab).toHaveAttribute("title", "/notes/" + longName);
    width = 200;
    resize();
    expect(list.scrollLeft).toBe(200);
    expect(tab).not.toHaveFocus();
  });

  it("translates vertical wheels only while the tab list can scroll", () => {
    render(<EditorTabBar groupId="group" />);
    const list = screen.getByRole("tablist");
    Object.defineProperties(list, {
      clientWidth: { value: 180 },
      scrollWidth: { value: 260 },
    });
    expect(fireEvent.wheel(list, { deltaY: 50, cancelable: true })).toBe(false);
    expect(list.scrollLeft).toBe(50);
    fireEvent.wheel(list, { deltaY: 20, ctrlKey: true });
    fireEvent.wheel(list, { deltaX: 10, deltaY: 20 });
    expect(list.scrollLeft).toBe(50);
    fireEvent.wheel(list, { deltaY: 60 });
    expect(list.scrollLeft).toBe(80);
    expect(fireEvent.wheel(list, { deltaY: 50, cancelable: true })).toBe(true);
  });

  it("allows renaming the displayed file only once its load completes", async () => {
    const store = useEditorStore.getState();
    store.beginTabLoad("group", "two", "/notes/next.md");
    render(<EditorTabBar groupId="group" />);
    fireEvent.contextMenu(screen.getByRole("tab", { name: "next.md" }));
    const rename = screen.getByRole("menuitem", { name: "重命名" });
    expect(rename).toBeDisabled();
    act(() =>
      store.completeTabLoad("group", "two", "/notes/next.md", "Loaded"),
    );
    expect(rename).toBeEnabled();
    fireEvent.click(rename);
    const input = screen.getByRole("textbox", { name: "重命名文件" });
    expect(input).toHaveValue("next");
    fireEvent.change(input, { target: { value: "changed" } });
    tabMocks.renameItem.mockResolvedValueOnce({
      code: CodeResult.Success,
      data: { treeData: [] },
    });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(tabMocks.renameItem).toHaveBeenCalledWith(
      "/notes/next.md",
      "changed",
      expect.anything(),
    );
    expect(useEditorStore.getState().panelGroups[0].tabs[1].filePath).toBe(
      "/notes/changed.md",
    );
  });

  it("keeps the newly opened file selected when the original rename finishes", async () => {
    const store = useEditorStore.getState();
    render(<EditorTabBar groupId="group" />);
    fireEvent.contextMenu(screen.getByRole("tab", { name: "one.md" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
    const input = screen.getByRole("textbox", { name: "重命名文件" });
    fireEvent.change(input, { target: { value: "renamed" } });
    tabMocks.renameItem.mockImplementationOnce(async () => {
      store.beginTabLoad("group", "one", "/notes/new.md");
      store.completeTabLoad("group", "one", "/notes/new.md", "Other file");
      useTreeStore.getState().setSelectedKey("/notes/new.md");
      return { code: CodeResult.Success, data: { treeData: [] } };
    });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(useTreeStore.getState().selectedKey).toBe("/notes/new.md");
    expect(useEditorStore.getState().panelGroups[0].tabs[0].filePath).toBe(
      "/notes/new.md",
    );
  });

  it.each(["menu", "input", "serialization", "write"])(
    "cancels a stale rename when the tab changes document during %s",
    async (stage) => {
      const store = useEditorStore.getState();
      const replace = () => {
        store.beginTabLoad("group", "two", "/notes/new.md");
        store.completeTabLoad("group", "two", "/notes/new.md", "Other file");
      };
      render(<EditorTabBar groupId="group" />);
      fireEvent.contextMenu(screen.getByRole("tab", { name: "two.md" }));
      const rename = screen.getByRole("menuitem", { name: "重命名" });
      if (stage === "menu") {
        act(replace);
        expect(rename).toBeDisabled();
        return;
      }
      fireEvent.click(rename);
      const input = screen.getByRole("textbox", { name: "重命名文件" });
      fireEvent.change(input, { target: { value: "changed" } });
      const unregister = registerEditorChangeFlusher(
        "group",
        "two",
        async () => {
          if (stage === "serialization") replace();
        },
      );
      const flush = vi
        .spyOn(editorSaveCoordinator, "flush")
        .mockImplementationOnce(async () => {
          if (stage === "write") replace();
          return true;
        });
      try {
        if (stage === "input") act(replace);
        await act(async () => {
          fireEvent.keyDown(input, { key: "Enter" });
        });
        expect(tabMocks.renameItem).not.toHaveBeenCalled();
        expect(input).not.toBeInTheDocument();
        expect(flush).toHaveBeenCalledTimes(stage === "write" ? 1 : 0);
        expect(useEditorStore.getState().panelGroups[0].tabs[1].filePath).toBe(
          "/notes/new.md",
        );
      } finally {
        unregister();
      }
    },
  );

  it("keeps the original file path when saving before a rename fails", async () => {
    vi.spyOn(editorSaveCoordinator, "flush").mockResolvedValueOnce(false);
    useEditorStore.getState().setTabDirty("group", "one", true);
    render(<EditorTabBar groupId="group" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
    const input = screen.getByRole("textbox", { name: "重命名文件" });
    fireEvent.change(input, { target: { value: "renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(showAppToast).toHaveBeenCalledWith(
        expect.stringContaining("文件尚未重命名"),
      ),
    );
    expect(tabMocks.renameItem).not.toHaveBeenCalled();
    const tab = useEditorStore.getState().panelGroups[0].tabs[0];
    expect(tab.filePath).toBe("/notes/one.md");
    expect(tab.isDirty).toBe(true);
  });

  it("exposes named close controls without a standalone new tab action", () => {
    render(<EditorTabBar groupId="group" />);
    expect(
      screen.getByRole("button", { name: "标签页操作" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭 one.md" })).toHaveAttribute(
      "tabindex",
      "0",
    );
    fireEvent.keyDown(screen.getAllByRole("tab")[0], { key: "Delete" });
    expect(closeEditorTab).toHaveBeenCalledWith("group", "one");
    expect(
      screen.queryByRole("button", { name: "新建标签页" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the tab menu inside the viewport at the bottom-right edge and on resize", () => {
    vi.stubGlobal("innerWidth", 520);
    vi.stubGlobal("innerHeight", 370);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return this.getAttribute("role") === "menu"
          ? new DOMRect(0, 0, 180, 260)
          : new DOMRect();
      },
    );
    render(<EditorTabBar groupId="group" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[1], {
      clientX: 513,
      clientY: 365,
    });
    const menu = screen.getByRole("menu");
    expect(menu).toHaveStyle({ left: "336px", top: "106px" });
    vi.stubGlobal("innerWidth", 340);
    vi.stubGlobal("innerHeight", 230);
    fireEvent(window, new Event("resize"));
    expect(menu).toHaveStyle({ left: "156px", top: "4px" });
    expect(menu).toHaveClass("overflow-y-auto");
  });

  it("opens, navigates and dismisses the context menu without a mouse", () => {
    render(<EditorTabBar groupId="group" />);
    const tab = screen.getAllByRole("tab")[0];
    tab.focus();
    fireEvent.keyDown(tab, { key: "F10", shiftKey: true });
    const close = screen.getByRole("menuitem", { name: "关闭" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "重命名" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(tab).toHaveFocus();
  });

  it("restores keyboard focus after closing through a button and the last tab menu", async () => {
    vi.mocked(closeEditorTab)
      .mockImplementationOnce(async (group, id) => {
        useEditorStore.getState().removeTab(group, id);
        return true;
      })
      .mockImplementationOnce(async (group, id) => {
        useEditorStore.getState().removeTab(group, id);
        return true;
      });
    render(<EditorTabBar groupId="group" />);
    const button = screen.getByRole("button", { name: "关闭 one.md" });
    button.focus();
    fireEvent.click(button);
    const next = screen.getByRole("tab", { name: "two.md" });
    await waitFor(() => expect(next).toHaveFocus());
    fireEvent.keyDown(next, { key: "ContextMenu" });
    fireEvent.click(screen.getByRole("menuitem", { name: "关闭" }));
    const list = screen.getByRole("tablist");
    await waitFor(() => expect(list).toHaveFocus());
    fireEvent.keyDown(list, { key: "F10", shiftKey: true });
    const create = screen.getByRole("menuitem", { name: "新建标签页" });
    expect(create).toHaveFocus();
    fireEvent.keyDown(create, { key: "Tab" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(list).toHaveFocus();
  });

  it.each([true, false])(
    "focuses the selected tab in the surviving active pane when a split disappears (closing active: %s)",
    async (closingActive) => {
      const store = useEditorStore.getState();
      store.addPanelGroup("horizontal", "group");
      store.addPanelGroup("vertical", "group");
      const [, closing, remaining] = useEditorStore.getState().panelGroups;
      store.setTabFilePath(
        closing.id,
        closing.activeTabId,
        "/notes/closing.md",
      );
      store.setTabFilePath(
        remaining.id,
        remaining.activeTabId,
        "/notes/remaining.md",
      );
      store.setActiveGroupId(closingActive ? closing.id : remaining.id);
      vi.mocked(closeEditorTab).mockImplementationOnce(async (group, id) => {
        useEditorStore.getState().removeTab(group, id);
        return true;
      });
      render(
        <>
          <EditorTabBar groupId="group" />
          <EditorTabBar groupId={closing.id} />
          <EditorTabBar groupId={remaining.id} />
        </>,
      );
      const tab = screen.getByRole("tab", { name: "closing.md" });
      tab.focus();
      fireEvent.keyDown(tab, { key: "Delete" });
      expect(tab).not.toBeInTheDocument();
      const selected = screen.getByRole("tab", {
        name: closingActive ? "one.md" : "remaining.md",
      });
      await waitFor(() => expect(selected).toHaveFocus());
    },
  );

  it("leaves focus in the editor when a slow tab close completes", async () => {
    let finish!: () => void;
    vi.mocked(closeEditorTab).mockImplementationOnce(async (group, id) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      useEditorStore.getState().removeTab(group, id);
      return true;
    });
    render(
      <>
        <EditorTabBar groupId="group" />
        <textarea />
      </>,
    );
    const tab = screen.getAllByRole("tab")[0];
    tab.focus();
    fireEvent.keyDown(tab, { key: "Delete" });
    const input = screen.getByRole("textbox");
    input.focus();
    await act(async () => finish());
    await new Promise(requestAnimationFrame);
    expect(input).toHaveFocus();
  });

  it("hides the configured toolbar actions in minimal layout", () => {
    useUIStore.setState({ layout: "minimal" });
    render(<EditorTabBar groupId="group" />);

    expect(
      screen.queryByRole("button", { name: "标签页操作" }),
    ).not.toBeInTheDocument();

    fireEvent.contextMenu(screen.getAllByRole("tab")[0]);
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "关闭",
      "重命名",
      "新建标签页",
      "浮动窗口",
      "在资源管理器中显示",
      "切换到源码模式",
      "向右拆分",
      "向下拆分",
    ]);
  });

  it("keeps a background tab as the discard target after the menu closes", async () => {
    useUIStore.setState({ layout: "minimal" });
    useTreeStore.setState({ treeRoot: { key: "/notes", title: "notes" } });
    tabMocks.detectGitRepo.mockResolvedValue({
      code: CodeResult.Success,
      data: { isGitRepo: true },
    });
    tabMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        files: [{ path: "two.md", working_dir: "M" }],
        not_added: [],
      },
    });
    tabMocks.discardWorkingTreeFiles.mockResolvedValue({
      code: CodeResult.Success,
    });
    render(<EditorTabBar groupId="group" />);
    fireEvent.contextMenu(screen.getAllByRole("tab")[1]);
    fireEvent.click(await screen.findByRole("menuitem", { name: "放弃更改" }));
    expect(await screen.findByText(/确定要放弃 "two.md"/)).toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(tabMocks.discardWorkingTreeFiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(tabMocks.discardWorkingTreeFiles).toHaveBeenCalledWith("/notes", [
        "two.md",
      ]),
    );
    expect(useEditorStore.getState().panelGroups[0].activeTabId).toBe("one");
  });

  it("applies migrated actions to the tab that opened the context menu", async () => {
    useUIStore.setState({ layout: "minimal" });
    render(<EditorTabBar groupId="group" />);

    fireEvent.contextMenu(screen.getAllByRole("tab")[1]);
    fireEvent.click(screen.getByRole("menuitem", { name: "切换到源码模式" }));

    await waitFor(() => {
      expect(useEditorStore.getState().panelGroups[0].tabs[1].mode).toBe(
        "source",
      );
    });
    expect(useEditorStore.getState().panelGroups[0].tabs[0].mode).toBe("rich");
  });

  it.each([
    ["向右拆分", "horizontal"],
    ["向下拆分", "vertical"],
  ])(
    "splits the clicked background document for %s without replacing the active tab",
    (name, direction) => {
      useEditorStore
        .getState()
        .setTabContent("group", "two", "updated second document");
      render(<EditorTabBar groupId="group" />);
      fireEvent.contextMenu(screen.getByRole("tab", { name: "two.md" }));
      fireEvent.click(screen.getByRole("menuitem", { name }));
      const [original, split] = useEditorStore.getState().panelGroups;
      expect(original.activeTabId).toBe("one");
      expect(split.direction).toBe(direction);
      expect(split.tabs[0]).toMatchObject({
        filePath: "/notes/two.md",
        content: "updated second document",
        documentId: "two",
      });
    },
  );

  it("enables splitting a loading background tab once its content arrives", () => {
    const store = useEditorStore.getState();
    store.beginTabLoad("group", "two", "/notes/next.md");
    render(<EditorTabBar groupId="group" />);
    fireEvent.contextMenu(screen.getByRole("tab", { name: "next.md" }));
    const split = screen.getByRole("menuitem", { name: "向右拆分" });
    const floating = screen.getByRole("menuitem", { name: "浮动窗口" });
    const toggle = screen.getByRole("menuitem", { name: "切换到源码模式" });
    expect(floating).toBeDisabled();
    expect(toggle).toBeDisabled();
    expect(split).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "向下拆分" })).toBeDisabled();
    act(() =>
      store.completeTabLoad("group", "two", "/notes/next.md", "Loaded"),
    );
    expect(split).toBeEnabled();
    expect(floating).toBeEnabled();
    expect(toggle).toBeEnabled();
    fireEvent.click(split);
    expect(useEditorStore.getState().panelGroups[1].tabs[0].content).toBe(
      "Loaded",
    );
  });

  it("routes subsequent commands to the pane that created a tab via its menu", () => {
    useEditorStore.getState().addPanelGroup("horizontal", "group");
    const otherGroup = useEditorStore.getState().panelGroups[1];
    render(<EditorTabBar groupId={otherGroup.id} />);
    fireEvent.contextMenu(screen.getByRole("tab"));
    fireEvent.click(screen.getByRole("menuitem", { name: "新建标签页" }));
    const state = useEditorStore.getState();
    expect(state.activeGroupId).toBe(otherGroup.id);
    expect(state.panelGroups[1].activeTabId).toBe(
      state.panelGroups[1].tabs[1].id,
    );
    expect(state.panelGroups[0].activeTabId).toBe("one");
  });

  it("keeps an empty minimal pane actionable from its context menu", () => {
    useUIStore.setState({ layout: "minimal" });
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group",
          direction: "horizontal",
          activeTabId: "",
          tabs: [],
        },
      ],
    });
    render(<EditorTabBar groupId="group" />);

    fireEvent.contextMenu(screen.getByRole("tablist"));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["新建标签页", "向右拆分", "向下拆分"]);
  });
});
