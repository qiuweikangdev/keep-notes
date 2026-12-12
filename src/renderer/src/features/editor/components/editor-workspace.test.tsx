import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEditorStore } from "@/store/editor.store";
import {
  backgroundEditorSaveCoordinator,
  editorSaveCoordinator,
  flushEditorChange,
  richDocumentSessionManager,
  subscribeToEditorFile,
} from "../lib/editor-runtime";
import {
  collectEditorFindRanges,
  scrollRangeIntoView,
} from "../lib/editor-find-highlights";
import { editorFindController } from "../lib/editor-find-controller";
import { EditorWorkspace } from "./editor-workspace";

vi.mock("@/hooks/use-electron", () => ({
  useElectron: () => ({
    openFile: vi.fn(),
  }),
}));

vi.mock("../lib/editor-runtime", () => ({
  flushEditorChange: vi.fn(async () => undefined),
  backgroundEditorSaveCoordinator: {
    cancel: vi.fn(),
  },
  editorCache: {
    setContent: vi.fn(),
  },
  editorSaveCoordinator: {
    schedule: vi.fn(),
  },
  richDocumentSessionManager: {
    discardPendingChange: vi.fn(),
    getRuntime: vi.fn(() => null),
    subscribeRuntime: vi.fn(() => () => {}),
    serializePendingChange: vi.fn(async () => undefined),
  },
  subscribeToEditorFile: vi.fn(() => () => {}),
}));

vi.mock("../lib/editor-find-highlights", () => ({
  clearEditorFindHighlights: vi.fn(),
  collectEditorFindRanges: vi.fn(() => []),
  renderEditorFindHighlightFallback: vi.fn(() => vi.fn()),
  selectEditorFindRanges: vi.fn(),
  scrollRangeIntoView: vi.fn(),
}));

vi.mock("./rich-document-pane", () => ({
  RichDocumentPane: ({
    groupId,
    tabId,
    path,
  }: {
    groupId: string;
    tabId: string;
    path: string;
  }) => (
    <div data-testid="rich-document-pane">{`${groupId}:${tabId}:${path}`}</div>
  ),
}));

vi.mock("./blocknote-editor", () => ({
  BlockNoteEditor: () => null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  useEditorStore.setState({
    activeGroupId: "group-1",
    panelGroups: [
      {
        id: "group-1",
        activeTabId: "tab-1",
        direction: "horizontal",
        tabs: [createTab("tab-1", "large.md", "# Large\n")],
      },
      {
        id: "group-2",
        activeTabId: "tab-2",
        direction: "horizontal",
        splitParentGroupId: "group-1",
        tabs: [createTab("tab-2", "large.md", createLargeContent())],
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.mocked(richDocumentSessionManager.getRuntime).mockReturnValue(null);
});

describe("EditorWorkspace split rich editor mount", () => {
  it("bounds long parse errors without hiding the preserved Markdown source", () => {
    const parseErrorMessage = "解析失败\n" + "x".repeat(1000);
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group-1",
          activeTabId: "tab-1",
          direction: "horizontal",
          tabs: [
            {
              ...createTab("tab-1", "broken.md", "# 原始内容"),
              mode: "source",
              parseErrorMessage,
            },
          ],
        },
      ],
    });
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveClass(
      "max-h-[35%]",
      "overflow-y-auto",
      "[overflow-wrap:anywhere]",
      "select-text",
    );
    expect(banner.textContent).toContain(parseErrorMessage);
    expect(screen.getByRole("textbox", { name: "Markdown 源码" })).toHaveValue(
      "# 原始内容",
    );
  });

  it("syncs source edits to an unnamed split without scheduling a disk save", () => {
    const source = {
      ...createTab("tab-1", "large.md", "# Draft"),
      filePath: null,
      mode: "source" as const,
    };
    useEditorStore.setState({
      panelGroups: [
        {
          id: "group-1",
          activeTabId: source.id,
          direction: "horizontal",
          tabs: [source],
        },
      ],
    });
    useEditorStore.getState().addPanelGroup("horizontal", "group-1");
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Markdown 源码" }), {
      target: { value: "# Edited draft" },
    });

    expect(useEditorStore.getState().panelGroups[1].tabs[0]).toMatchObject({
      content: "# Edited draft",
      isDirty: true,
      reloadKey: 1,
    });
    expect(
      richDocumentSessionManager.discardPendingChange,
    ).toHaveBeenCalledWith("keep-notes-untitled://tab-1");
    expect(editorSaveCoordinator.schedule).not.toHaveBeenCalled();
  });

  it("routes shortcuts to the source pane receiving focus or a second click", () => {
    useEditorStore.getState().setTabMode("group-2", "tab-2", "source");
    render(<EditorWorkspace groupId="group-2" tabId="tab-2" />);
    const source = screen.getByRole("textbox", { name: "Markdown 源码" });
    fireEvent.focus(source);
    expect(useEditorStore.getState().activeGroupId).toBe("group-2");
    act(() => useEditorStore.getState().setActiveGroupId("group-1"));
    fireEvent.pointerDown(source);
    expect(useEditorStore.getState().activeGroupId).toBe("group-2");
  });

  it("leaves activation of inactive rich previews to their own scrollbar handler", () => {
    render(<EditorWorkspace groupId="group-2" tabId="tab-2" />);
    const preview = screen.getByTestId("rich-document-pane");
    preview.className = "rich-virtual-preview";
    fireEvent.pointerDown(preview);
    fireEvent.focus(preview);
    expect(useEditorStore.getState().activeGroupId).toBe("group-1");
  });

  it("restores each source tab's scroll position without replaying scroll events", () => {
    const state = useEditorStore.getState();
    state.setTabMode("group-1", "tab-1", "source");
    const otherId = state.addTab("group-1", "next.md");
    state.setTabMode("group-1", otherId, "source");
    state.setActiveTab("group-1", "tab-1");
    const view = render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    const source = () =>
      view.getByRole("textbox", {
        name: "Markdown 源码",
      });
    fireEvent.scroll(source(), { target: { scrollTop: 321 } });
    act(() => state.setActiveTab("group-1", otherId));
    view.rerender(<EditorWorkspace groupId="group-1" tabId={otherId} />);
    expect(source().scrollTop).toBe(0);
    act(() => state.setActiveTab("group-1", "tab-1"));
    view.rerender(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    expect(source().scrollTop).toBe(321);
  });

  it("does not move the source caret back to a search hit after typing", async () => {
    const state = useEditorStore.getState();
    state.setTabMode("group-1", "tab-1", "source");
    state.setTabContent("group-1", "tab-1", "a\r\nneedle");
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    const source = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Markdown 源码",
    });
    act(() => editorFindController.open("group-1", "tab-1"));
    fireEvent.change(screen.getByPlaceholderText("查找"), {
      target: { value: "needle" },
    });
    await waitFor(() => expect(source.selectionStart).toBe(2));
    expect(source.selectionEnd).toBe(8);
    source.focus();
    fireEvent.change(source, {
      target: { value: "ax\nneedle", selectionStart: 2, selectionEnd: 2 },
    });
    await act(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    expect([source.selectionStart, source.selectionEnd]).toEqual([2, 2]);
  });

  it("distinguishes invalid regexes from searches with no matches and recovers on edit", () => {
    const state = useEditorStore.getState();
    state.setTabMode("group-1", "tab-1", "source");
    state.setTabContent("group-1", "tab-1", "[a]");
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    act(() => editorFindController.open("group-1", "tab-1"));
    const input = screen.getByRole("textbox", { name: "查找" });
    fireEvent.change(input, { target: { value: "[" } });
    expect(screen.getByRole("status")).toHaveTextContent("1/1");
    fireEvent.click(screen.getByRole("button", { name: "使用正则表达式" }));
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("正则无效");
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    const replace = screen.getByRole("button", { name: "替换全部匹配" });
    expect(replace).toBeDisabled();
    fireEvent.change(input, { target: { value: "[b]" } });
    expect(input).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("status")).toHaveTextContent("无结果");
    fireEvent.change(input, { target: { value: "[a]" } });
    expect(screen.getByRole("status")).toHaveTextContent("1/1");
    expect(replace).toBeEnabled();
  });

  it("resets field undo history when reopening search after a replacement", async () => {
    useEditorStore.getState().setTabMode("group-1", "tab-1", "source");
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    const source = screen.getByRole("textbox", { name: "Markdown 源码" });
    act(() => editorFindController.open("group-1", "tab-1"));
    const query = screen.getByPlaceholderText("查找");
    fireEvent.change(query, { target: { value: "Large" } });
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    fireEvent.change(screen.getByPlaceholderText("替换"), {
      target: { value: "Edited" },
    });
    fireEvent.click(screen.getByRole("button", { name: "替换当前匹配" }));
    await waitFor(() => expect(source).toHaveValue("# Edited\n"));
    fireEvent.change(query, { target: { value: "Edited" } });
    fireEvent.keyDown(query, { key: "Escape" });
    act(() => editorFindController.open("group-1", "tab-1"));
    const reopened = screen.getByPlaceholderText("查找");
    expect(fireEvent.keyDown(reopened, { key: "z", metaKey: true })).toBe(
      false,
    );
    await waitFor(() => expect(source).toHaveValue("# Large\n"));
  });

  it("never selects the text between separate matches", async () => {
    const state = useEditorStore.getState();
    state.setTabMode("group-1", "tab-1", "source");
    state.setTabContent("group-1", "tab-1", "a protected a");
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    act(() => editorFindController.open("group-1", "tab-1"));
    const input = screen.getByPlaceholderText("查找");
    fireEvent.change(input, { target: { value: "a" } });
    const button = screen.getByRole("button", { name: "全选匹配" });
    expect(button).toBeDisabled();
    fireEvent.change(input, { target: { value: "protected" } });
    fireEvent.click(button);
    const source = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Markdown 源码",
    });
    expect(source.value.slice(source.selectionStart, source.selectionEnd)).toBe(
      "protected",
    );
  });

  it("cancels replacement if a split edit moves the source draft to a new tab", async () => {
    const state = useEditorStore.getState();
    state.setTabMode("group-1", "tab-1", "source");
    vi.mocked(flushEditorChange).mockImplementationOnce(async () => {
      state.addTab("group-1");
    });
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    act(() => editorFindController.open("group-1", "tab-1"));
    fireEvent.change(screen.getByPlaceholderText("查找"), {
      target: { value: "Large" },
    });
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "替换全部匹配" }));
    });
    expect(flushEditorChange).toHaveBeenCalledWith("group-1", "tab-1");
    expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
      "# Large\n",
    );
    expect(editorSaveCoordinator.schedule).not.toHaveBeenCalled();
  });

  it("opens source mode without rewriting trailing blank lines", () => {
    const source = `# Original${"\n".repeat(6)}`;
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1"
                  ? { ...tab, content: source, mode: "source" as const }
                  : tab,
              ),
            }
          : group,
      ),
    }));

    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);

    expect(screen.getByRole("textbox", { name: "Markdown 源码" })).toHaveValue(
      source,
    );
    expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
      source,
    );
    expect(backgroundEditorSaveCoordinator.cancel).not.toHaveBeenCalled();
    expect(
      richDocumentSessionManager.discardPendingChange,
    ).not.toHaveBeenCalled();
    expect(editorSaveCoordinator.schedule).not.toHaveBeenCalled();
  });

  it("leaves rich file watching to the document session host", () => {
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);

    expect(subscribeToEditorFile).not.toHaveBeenCalled();
  });

  it("keeps unsaved source edits when an external file update arrives", () => {
    let emitExternalChange: ((content: string) => void) | null = null;
    vi.mocked(subscribeToEditorFile).mockImplementationOnce(
      (_path, listener) => {
        emitExternalChange = listener;
        return vi.fn();
      },
    );
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1"
                  ? {
                      ...tab,
                      mode: "source" as const,
                      isDirty: true,
                      saveStatus: "error" as const,
                      errorMessage: "save failed",
                      parseErrorMessage: "parse failed",
                    }
                  : tab,
              ),
            }
          : group,
      ),
    }));
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    const editor = screen.getByRole("textbox");
    editor.scrollTop = 480;
    fireEvent.scroll(editor);

    act(() => {
      emitExternalChange?.("# Updated outside\n\nNew content\n");
    });

    expect(editor).toHaveValue("# Large\n");
    expect(editor.scrollTop).toBe(480);
    const tab = useEditorStore
      .getState()
      .panelGroups[0].tabs.find((candidate) => candidate.id === "tab-1");
    expect(tab).toMatchObject({
      scrollTop: 480,
      isDirty: true,
      saveStatus: "error",
      errorMessage: "save failed",
      parseErrorMessage: "parse failed",
      loadStatus: "ready",
    });
  });

  it("cleans source state without reloading rich tabs after prioritized synchronization", () => {
    let emitExternalChange: ((content: string) => void) | null = null;
    vi.mocked(subscribeToEditorFile).mockImplementationOnce(
      (_path, listener) => {
        emitExternalChange = listener;
        return vi.fn();
      },
    );
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1"
                  ? {
                      ...tab,
                      mode: "source" as const,
                      isDirty: true,
                      saveStatus: "error" as const,
                      errorMessage: "save failed",
                      parseErrorMessage: "parse failed",
                    }
                  : tab,
              ),
            }
          : group,
      ),
    }));
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    const editor = screen.getByRole("textbox");
    editor.scrollTop = 480;
    fireEvent.scroll(editor);
    const externalContent = "# Updated by prioritized rich listener\n";

    act(() => {
      useEditorStore.getState().syncFileContent("large.md", externalContent);
    });
    const richReloadKeyBeforeSourceListener = useEditorStore
      .getState()
      .panelGroups[1].tabs.find(
        (candidate) => candidate.id === "tab-2",
      )?.reloadKey;
    act(() => {
      emitExternalChange?.(externalContent);
    });

    const state = useEditorStore.getState();
    const sourceTab = state.panelGroups[0].tabs.find(
      (candidate) => candidate.id === "tab-1",
    );
    const richTab = state.panelGroups[1].tabs.find(
      (candidate) => candidate.id === "tab-2",
    );
    expect(sourceTab).toMatchObject({
      scrollTop: 480,
      isDirty: false,
      saveStatus: "clean",
      errorMessage: null,
      parseErrorMessage: null,
      loadStatus: "ready",
    });
    expect(richTab?.reloadKey).toBe(richReloadKeyBeforeSourceListener);
  });

  it("keeps pending source visible but prevents typing and replacing into the previous file", async () => {
    const store = useEditorStore.getState();
    store.setTabMode("group-1", "tab-1", "source");
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    act(() => editorFindController.open("group-1", "tab-1"));
    fireEvent.change(screen.getByPlaceholderText("查找"), {
      target: { value: "Large" },
    });
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "替换全部匹配" }));
      store.beginTabLoad("group-1", "tab-1", "next.md");
    });
    const source = screen.getByRole("textbox", { name: "Markdown 源码" });
    fireEvent.change(source, { target: { value: "wrong document" } });
    expect(editorSaveCoordinator.schedule).not.toHaveBeenCalled();
    expect(source).toHaveValue("# Large\n");
    expect(source.closest("[inert]")).not.toBeNull();
    expect(screen.queryByRole("search")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("正在加载");
    act(() => store.completeTabLoad("group-1", "tab-1", "next.md", "# New"));
    const loaded = screen.getByRole("textbox", { name: "Markdown 源码" });
    expect(loaded.closest("[inert]")).toBeNull();
    expect(screen.getByRole("search")).toBeVisible();
    fireEvent.change(loaded, { target: { value: "# Edited" } });
    expect(editorSaveCoordinator.schedule).toHaveBeenCalledWith(
      "next.md",
      "# Edited",
    );
  });

  it("ignores an old-path external update while a new source file is loading", () => {
    let emitExternalChange: ((content: string) => void) | null = null;
    vi.mocked(subscribeToEditorFile).mockImplementationOnce(
      (_path, listener) => {
        emitExternalChange = listener;
        return vi.fn();
      },
    );
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1" ? { ...tab, mode: "source" as const } : tab,
              ),
            }
          : group,
      ),
    }));
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);

    act(() => {
      useEditorStore.getState().beginTabLoad("group-1", "tab-1", "next.md");
      emitExternalChange?.("# Old file changed during switch\n");
    });

    let tab = useEditorStore
      .getState()
      .panelGroups[0].tabs.find((candidate) => candidate.id === "tab-1");
    expect(tab).toMatchObject({
      filePath: "large.md",
      pendingFilePath: "next.md",
      loadStatus: "loading",
    });

    act(() => {
      useEditorStore
        .getState()
        .completeTabLoad("group-1", "tab-1", "next.md", "# Next file\n");
    });
    tab = useEditorStore
      .getState()
      .panelGroups[0].tabs.find((candidate) => candidate.id === "tab-1");
    expect(tab).toMatchObject({
      filePath: "next.md",
      pendingFilePath: null,
      content: "# Next file\n",
      loadStatus: "ready",
    });
  });

  it("mounts a large split rich editor without a raw Markdown transition", () => {
    render(<EditorWorkspace groupId="group-2" tabId="tab-2" />);

    expect(screen.queryByTestId("split-rich-editor-snapshot")).toBeNull();
    expect(screen.getByTestId("rich-document-pane")).toHaveTextContent(
      "group-2:tab-2:large.md",
    );
  });

  it("mounts normal rich editor panes immediately", () => {
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);

    expect(screen.queryByTestId("split-rich-editor-snapshot")).toBeNull();
    expect(screen.getByTestId("rich-document-pane")).toHaveTextContent(
      "group-1:tab-1:large.md",
    );
  });

  it("mounts an editable rich pane for an unnamed tab", () => {
    useEditorStore.setState({
      activeGroupId: "group-1",
      panelGroups: [
        {
          id: "group-1",
          activeTabId: "tab-untitled",
          direction: "horizontal",
          tabs: [createTab("tab-untitled", null, "")],
        },
      ],
    });

    render(<EditorWorkspace groupId="group-1" tabId="tab-untitled" />);

    expect(screen.getByTestId("rich-document-pane")).toHaveTextContent(
      "group-1:tab-untitled:keep-notes-untitled://tab-untitled",
    );
  });

  it("binds a new rich tab to the dragged file while its content is loading", () => {
    useEditorStore.setState({
      activeGroupId: "group-1",
      panelGroups: [
        {
          id: "group-1",
          activeTabId: "tab-dropped",
          direction: "horizontal",
          tabs: [
            {
              ...createTab("tab-dropped", null, ""),
              pendingFilePath: "/notes/dragged.md",
              loadStatus: "loading",
            },
          ],
        },
      ],
    });

    render(<EditorWorkspace groupId="group-1" tabId="tab-dropped" />);

    expect(screen.getByTestId("rich-document-pane")).toHaveTextContent(
      "group-1:tab-dropped:/notes/dragged.md",
    );
  });

  it("opens the find widget outside the translucent editor tree", () => {
    const { container } = render(
      <EditorWorkspace groupId="group-1" tabId="tab-1" />,
    );

    act(() => {
      editorFindController.open("group-1", "tab-1");
    });

    const widget = screen.getByRole("search", {
      name: "文件内搜索与替换",
    });
    expect(widget).toBeInTheDocument();
    expect(container).not.toContainElement(widget);
  });

  it("restores the source highlight when reopening the same query", async () => {
    useEditorStore.getState().setTabMode("group-1", "tab-1", "source");
    const { container } = render(
      <EditorWorkspace groupId="group-1" tabId="tab-1" />,
    );
    act(() => editorFindController.open("group-1", "tab-1"));
    const search = screen.getByPlaceholderText("查找");
    fireEvent.change(search, { target: { value: "Large" } });
    const hit = () => container.querySelector("[data-source-find-highlight]");
    expect(hit()).toHaveTextContent("Large");
    screen.getByRole("textbox", { name: "Markdown 源码" }).focus();
    expect(hit()).toBeNull();
    act(() => editorFindController.open("group-1", "tab-1"));
    await waitFor(() => expect(search).toHaveFocus());
    expect(hit()).toHaveTextContent("Large");
  });

  it("keeps IME keys local and restores the editor after Escape in replace or a toolbar button", () => {
    useEditorStore.getState().setTabMode("group-1", "tab-1", "source");
    useEditorStore.getState().setTabContent("group-1", "tab-1", "a a");
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    const editor = screen.getByRole("textbox", { name: "Markdown 源码" });
    editor.focus();
    fireEvent.keyDown(editor, { key: "f", ctrlKey: true });
    const query = screen.getByPlaceholderText("查找");
    fireEvent.change(query, { target: { value: "a" } });
    fireEvent.keyDown(query, { key: "Enter", isComposing: true });
    expect(screen.getByText("1/2")).toBeInTheDocument();
    fireEvent.keyDown(query, { key: "Escape", keyCode: 229 });
    expect(query).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    const replace = screen.getByPlaceholderText("替换");
    replace.focus();
    fireEvent.keyDown(replace, { key: "Escape" });
    expect(screen.queryByRole("search")).toBeNull();
    expect(editor).toHaveFocus();
    fireEvent.keyDown(editor, { key: "f", ctrlKey: true });
    fireEvent.keyDown(screen.getByRole("button", { name: "全字匹配" }), {
      key: "Escape",
    });
    expect(editor).toHaveFocus();
  });

  it("refocuses the find input when search is requested again", async () => {
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);

    act(() => {
      editorFindController.open("group-1", "tab-1");
    });

    const searchInput = screen.getByPlaceholderText("查找");
    await waitFor(() => expect(searchInput).toHaveFocus());

    const otherButton = document.createElement("button");
    document.body.append(otherButton);
    otherButton.focus();
    expect(otherButton).toHaveFocus();

    act(() => {
      editorFindController.open("group-1", "tab-1");
    });

    await waitFor(() => expect(searchInput).toHaveFocus());
    otherButton.remove();
  });

  it("keeps the current rich pane mounted while the next file is loading", () => {
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1"
                  ? {
                      ...tab,
                      pendingFilePath: "next.md",
                      loadStatus: "loading" as const,
                    }
                  : tab,
              ),
            }
          : group,
      ),
    }));

    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);

    expect(screen.getByTestId("rich-document-pane")).toHaveTextContent(
      "group-1:tab-1:large.md",
    );
    expect(screen.queryByTestId("editor-loading-skeleton")).toBeNull();
  });

  it("cancels a pending rich-text save before source editing takes ownership", async () => {
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1" ? { ...tab, mode: "source" as const } : tab,
              ),
            }
          : group,
      ),
    }));
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "# Source edit\n" },
    });

    await waitFor(() => {
      expect(backgroundEditorSaveCoordinator.cancel).toHaveBeenCalledWith(
        "large.md",
      );
      expect(
        richDocumentSessionManager.discardPendingChange,
      ).toHaveBeenCalledWith("large.md");
    });
  });

  it("cancels pending rich work before source-mode replace all", async () => {
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1" ? { ...tab, mode: "source" as const } : tab,
              ),
            }
          : group,
      ),
    }));
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    act(() => editorFindController.open("group-1", "tab-1"));

    fireEvent.change(screen.getByPlaceholderText("查找"), {
      target: { value: "Large" },
    });
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    fireEvent.change(screen.getByPlaceholderText("替换"), {
      target: { value: "Updated" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "替换全部匹配" }),
    );

    await waitFor(() => {
      expect(backgroundEditorSaveCoordinator.cancel).toHaveBeenCalledWith(
        "large.md",
      );
      expect(
        richDocumentSessionManager.discardPendingChange,
      ).toHaveBeenCalledWith("large.md");
    });
  });

  it("refreshes live matches without waiting for the Markdown snapshot and unsubscribes on close", async () => {
    const surface = document.createElement("div");
    surface.textContent = "needle";
    document.body.append(surface);
    const range = document.createRange();
    range.selectNodeContents(surface);
    let onChange: (() => void) | undefined;
    const unsubscribe = vi.fn();
    const runtime = {
      surface,
      subscribeDocument: (listener: () => void) => {
        onChange = listener;
        return unsubscribe;
      },
    } as unknown as NonNullable<
      ReturnType<typeof richDocumentSessionManager.getRuntime>
    >;
    vi.mocked(richDocumentSessionManager.getRuntime).mockReturnValue(runtime);
    vi.mocked(collectEditorFindRanges).mockReturnValue([range]);
    const view = render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    try {
      act(() => editorFindController.open("group-1", "tab-1"));
      fireEvent.change(screen.getByPlaceholderText("查找"), {
        target: { value: "needle" },
      });
      await screen.findByText("1/1");
      await waitFor(() =>
        expect(scrollRangeIntoView).toHaveBeenCalledWith(range),
      );
      vi.mocked(scrollRangeIntoView).mockClear();
      vi.mocked(collectEditorFindRanges).mockReturnValue([range, range]);
      act(() => onChange?.());
      await screen.findByText("1/2");
      expect(scrollRangeIntoView).not.toHaveBeenCalled();
      expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
        "# Large\n",
      );
      view.unmount();
      expect(unsubscribe).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
      surface.remove();
      vi.mocked(richDocumentSessionManager.getRuntime).mockReturnValue(null);
      vi.mocked(collectEditorFindRanges).mockReturnValue([]);
    }
  });

  it("serializes live rich content before applying find replacement", async () => {
    // 源码分栏替换需要先冲刷同文档的富文本；纯富文本替换在真实会话中单独验证。
    mockPendingSplitEdit();
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1" ? { ...tab, content: "# Large\n" } : tab,
              ),
            }
          : group,
      ),
    }));
    vi.mocked(
      richDocumentSessionManager.serializePendingChange,
    ).mockImplementationOnce(async () => {
      useEditorStore
        .getState()
        .setTabContent("group-1", "tab-1", "# Latest live input\n\nLarge\n");
    });
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    act(() => editorFindController.open("group-1", "tab-1"));

    fireEvent.change(screen.getByPlaceholderText("查找"), {
      target: { value: "Large" },
    });
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    fireEvent.change(screen.getByPlaceholderText("替换"), {
      target: { value: "Updated" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "替换全部匹配" }),
    );

    await waitFor(() => {
      expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
        "# Latest live input\n\nUpdated\n",
      );
    });
    expect(
      richDocumentSessionManager.serializePendingChange,
    ).toHaveBeenCalledWith("large.md");
    expect(
      vi.mocked(richDocumentSessionManager.serializePendingChange).mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(richDocumentSessionManager.discardPendingChange).mock
        .invocationCallOrder[0],
    );
  });

  it("does not apply a replacement undo snapshot to another tab", async () => {
    useEditorStore.setState({
      activeGroupId: "group-1",
      panelGroups: [
        {
          id: "group-1",
          activeTabId: "tab-a",
          direction: "horizontal",
          tabs: [
            { ...createTab("tab-a", "a.md", "token A"), mode: "source" },
            { ...createTab("tab-b", "b.md", "token B"), mode: "source" },
          ],
        },
      ],
    });
    const view = render(<EditorWorkspace groupId="group-1" tabId="tab-a" />);
    act(() => editorFindController.open("group-1", "tab-a"));
    fireEvent.change(screen.getByPlaceholderText("查找"), {
      target: { value: "token" },
    });
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    fireEvent.change(screen.getByPlaceholderText("替换"), {
      target: { value: "changed" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "替换全部匹配" }),
    );
    await waitFor(() => {
      expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
        "changed A",
      );
    });

    act(() => useEditorStore.getState().setActiveTab("group-1", "tab-b"));
    view.rerender(<EditorWorkspace groupId="group-1" tabId="tab-b" />);
    fireEvent.keyDown(screen.getByRole("search"), {
      key: "z",
      ctrlKey: true,
    });

    expect(useEditorStore.getState().panelGroups[0].tabs[1].content).toBe(
      "token B",
    );
  });

  it("flushes live edits before replacement undo and preserves newer input", async () => {
    mockPendingSplitEdit();
    useEditorStore
      .getState()
      .setTabContent("group-1", "tab-1", "token original");
    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);
    act(() => editorFindController.open("group-1", "tab-1"));
    fireEvent.change(screen.getByPlaceholderText("查找"), {
      target: { value: "token" },
    });
    fireEvent.click(screen.getByRole("button", { name: "展开替换" }));
    fireEvent.change(screen.getByPlaceholderText("替换"), {
      target: { value: "changed" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "替换全部匹配" }),
    );
    await waitFor(() =>
      expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
        "changed original",
      ),
    );

    vi.mocked(
      richDocumentSessionManager.serializePendingChange,
    ).mockImplementationOnce(async () => {
      useEditorStore
        .getState()
        .setTabContent("group-1", "tab-1", "changed original with new input");
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("search"), {
        key: "z",
        ctrlKey: true,
      });
    });
    expect(
      richDocumentSessionManager.serializePendingChange,
    ).toHaveBeenCalledTimes(2);
    expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
      "changed original with new input",
    );
  });

  it("preserves empty nested list items when opening source mode", () => {
    useEditorStore.setState((state) => ({
      panelGroups: state.panelGroups.map((group) =>
        group.id === "group-1"
          ? {
              ...group,
              tabs: group.tabs.map((tab) =>
                tab.id === "tab-1"
                  ? {
                      ...tab,
                      content: "* item\n  * nested\n    *\n",
                      mode: "source" as const,
                    }
                  : tab,
              ),
            }
          : group,
      ),
    }));

    render(<EditorWorkspace groupId="group-1" tabId="tab-1" />);

    expect(screen.getByRole("textbox", { name: "Markdown 源码" })).toHaveValue(
      "* item\n  * nested\n    *\n",
    );
    expect(useEditorStore.getState().panelGroups[0].tabs[0].content).toBe(
      "* item\n  * nested\n    *\n",
    );
    expect(backgroundEditorSaveCoordinator.cancel).not.toHaveBeenCalled();
    expect(
      richDocumentSessionManager.discardPendingChange,
    ).not.toHaveBeenCalled();
  });
});

function mockPendingSplitEdit() {
  useEditorStore.getState().setTabMode("group-1", "tab-1", "source");
  vi.mocked(richDocumentSessionManager.getRuntime).mockReturnValue({
    hasPendingDocumentChange: () => true,
  } as NonNullable<ReturnType<typeof richDocumentSessionManager.getRuntime>>);
}

function createLargeContent() {
  return `# Large\n${"content line\n".repeat(900)}`;
}

function createTab(id: string, filePath: string | null, content: string) {
  return {
    id,
    filePath,
    pendingFilePath: null,
    content,
    wordCount: content.length,
    isDirty: false,
    reloadKey: 0,
    mode: "rich" as const,
    loadStatus: "ready" as const,
    saveStatus: "clean" as const,
    errorMessage: null,
    parseErrorMessage: null,
    scrollTop: 0,
  };
}
