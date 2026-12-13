import type { ComponentProps, PropsWithChildren } from "react";
import type { TitleBar } from "@/components/layout/title-bar";
import {
  act,
  cleanup,
  fireEvent,
  render as baseRender,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DragResizeProvider } from "@/components/drag-resize-provider";
import { useEditorStore } from "@/store/editor.store";
import { useTreeStore } from "@/store/tree.store";
import { DIFF_TOAST_EVENT } from "@/features/diff/lib/diff-toast";
import { APP_TOAST_EVENT } from "@/lib/app-toast";

const closeDiff = vi.fn();
const checkFileDiscardMock = vi.hoisted(() => vi.fn());
const discardFileChangesMock = vi.hoisted(() => vi.fn());
const dialogRootStateMock = vi.hoisted(() => ({
  onOpenChange: null as ((open: boolean) => void) | null,
}));
const diffStateMock = vi.hoisted(() => ({
  isOpen: true,
  source: "worktree" as "worktree" | "staged" | "history",
  oldContent: "# old",
  newContent: "# new",
}));
const editorTabActionsMock = vi.hoisted(() => ({
  showGitActions: false,
  handleDiff: vi.fn(),
  handleOpenFloatingWindow: vi.fn(),
  onNewTab: vi.fn(),
  onSplitRight: vi.fn(),
  onSplitDown: vi.fn(),
  tab: null as { filePath: string; loadStatus?: string } | null,
}));

vi.mock("react-resizable-panels", () => ({
  Panel: ({ children }: PropsWithChildren) => <div>{children}</div>,
  PanelGroup: ({ children }: PropsWithChildren) => <div>{children}</div>,
  PanelResizeHandle: ({
    children,
    onDragging,
    ...props
  }: PropsWithChildren<{ onDragging?: (isDragging: boolean) => void }>) => (
    <div
      data-testid="sidebar-panel-resize-handle"
      onPointerDown={() => onDragging?.(true)}
      onPointerUp={() => onDragging?.(false)}
      {...props}
    >
      {children}
    </div>
  ),
}));

vi.mock("@/components/ui/dialog", () => ({
  ...(() => {
    const React = require("react");
    return {
      Dialog: {
        Root: ({
          children,
          open,
          onOpenChange,
        }: PropsWithChildren<{
          open?: boolean;
          onOpenChange?: (open: boolean) => void;
        }>) => {
          dialogRootStateMock.onOpenChange = onOpenChange ?? null;
          return open ? <div data-testid="dialog-root">{children}</div> : null;
        },
        Title: ({ children }: PropsWithChildren) => <h2>{children}</h2>,
      },
      DialogContent: React.forwardRef(
        (
          {
            children,
            showCloseButton: _showCloseButton,
            ...props
          }: PropsWithChildren<{ showCloseButton?: boolean }>,
          ref: React.ForwardedRef<HTMLDivElement>,
        ) => (
          <div ref={ref} data-testid="diff-dialog-content" {...props}>
            {children}
          </div>
        ),
      ),
      DialogHeader: ({ children }: PropsWithChildren) => <div>{children}</div>,
    };
  })(),
}));

vi.mock("@/features/editor", () => ({
  Editor: () => <div>Editor</div>,
}));

vi.mock("@/features/editor/components/editor-bridge", () => ({
  EditorBridge: () => null,
}));

vi.mock("@/features/editor/lib/discard-file-changes", () => ({
  discardFileChanges: discardFileChangesMock,
  checkFileDiscard: checkFileDiscardMock,
}));

vi.mock("@/features/editor/lib/use-editor-tab-actions", () => ({
  useEditorTabActions: () => editorTabActionsMock,
}));

vi.mock("@/components/layout/sidebar", () => ({
  Sidebar: () => <div>Sidebar</div>,
}));

vi.mock("@/components/layout/title-bar", () => ({
  TitleBar: ({ editorActions }: ComponentProps<typeof TitleBar>) => (
    <div>
      {editorActions?.gitActions && (
        <>
          <button onClick={editorActions.gitActions.onDiff}>比较差异</button>
          <button onClick={editorActions.gitActions.onRequestDiscard}>
            放弃更改
          </button>
        </>
      )}
    </div>
  ),
}));

vi.mock("@/hooks/use-panel", () => ({
  usePanel: () => ({
    panelSize: 20,
    collapsed: false,
    toggleCollapse: vi.fn(),
    handleResize: vi.fn(),
  }),
}));

vi.mock("@/features/settings", () => ({
  SettingsModal: () => null,
}));

vi.mock("@/features/diff", () => ({
  DiffViewer: () => <div>DiffViewer</div>,
}));

vi.mock("@/components/ui/confirm-dialog", () => ({
  ConfirmDialog: ({
    open,
    onOpenChange,
    title,
    description,
    confirmText = "确认",
    onConfirm,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description: string;
    confirmText?: string;
    onConfirm: () => void | Promise<void>;
  }) =>
    open ? (
      <div role="dialog">
        <h2>{title}</h2>
        <p>{description}</p>
        <button
          type="button"
          onClick={async () => {
            await onConfirm();
            onOpenChange(false);
          }}
        >
          {confirmText}
        </button>
      </div>
    ) : null,
}));

vi.mock("@/store/diff.store", () => {
  return {
    useDiffStore: (
      selector: (value: {
        isOpen: boolean;
        isLoading: boolean;
        oldContent: string;
        newContent: string;
        filePath: string;
        source: "worktree" | "staged" | "history";
        closeDiff: typeof closeDiff;
      }) => unknown,
    ) =>
      selector({
        isOpen: diffStateMock.isOpen,
        isLoading: false,
        oldContent: diffStateMock.oldContent,
        newContent: diffStateMock.newContent,
        filePath: "D:\\notes\\readme.md",
        source: diffStateMock.source,
        closeDiff,
      }),
  };
});

import { HomePage } from "./home-page";

function render(
  ui: Parameters<typeof baseRender>[0],
  options?: Parameters<typeof baseRender>[1],
) {
  return baseRender(ui, {
    ...options,
    wrapper: ({ children }) => (
      <DragResizeProvider debounceMs={0}>{children}</DragResizeProvider>
    ),
  });
}

describe("HomePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editorTabActionsMock.tab = null;
    editorTabActionsMock.showGitActions = false;
    dialogRootStateMock.onOpenChange = null;
    diffStateMock.isOpen = true;
    diffStateMock.source = "worktree";
    diffStateMock.oldContent = "# old";
    diffStateMock.newContent = "# new";
    checkFileDiscardMock.mockResolvedValue("untracked");
    discardFileChangesMock.mockResolvedValue({ success: false });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        getPlatform: () => "win32",
        consumeWindowOpenTarget: () => null,
        onWindowOpenTarget: () => () => undefined,
      },
    });
    useTreeStore.setState({
      treeRoot: { title: "notes", key: "D:\\notes" },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps the main workspace aligned with the rounded window surface", () => {
    render(<HomePage />);

    const workspace = document.querySelector<HTMLElement>(".workspace-shell");
    expect(workspace).toHaveClass("h-full", "min-h-0", "w-full");
    expect(workspace).toHaveStyle({ borderRadius: "10px" });
  });

  it("keeps the sidebar and editor adjacent while retaining the resize hit area", () => {
    render(<HomePage />);

    const handle = screen.getByTestId("sidebar-panel-resize-handle");
    expect(handle).toHaveStyle({ width: "0px", minWidth: "0px" });
    expect(
      screen.queryByTestId("sidebar-panel-resize-divider"),
    ).not.toBeInTheDocument();

    fireEvent.pointerDown(handle, { pointerId: 1, button: 0 });

    expect(screen.getByTestId("sidebar-panel-resize-divider")).toHaveStyle({
      width: "3px",
      backgroundColor: "var(--border-color)",
    });

    fireEvent.pointerUp(handle, { pointerId: 1 });

    expect(
      screen.queryByTestId("sidebar-panel-resize-divider"),
    ).not.toBeInTheDocument();
  });

  it("does not apply editor opacity to the sidebar workspace container", () => {
    const appearance = useEditorStore.getState().appearance;
    useEditorStore.setState({
      appearance: { ...appearance, opacity: 60 },
    });

    try {
      render(<HomePage />);

      const workspaceGroup = document.querySelector<HTMLElement>(
        ".workspace-panel-group",
      );
      expect(workspaceGroup?.style.opacity).toBe("");
    } finally {
      useEditorStore.setState({ appearance });
    }
  });

  it("只在当前标签是仓库内已加载的文件时提供 Git 操作", () => {
    diffStateMock.isOpen = false;
    editorTabActionsMock.tab = { filePath: "D:\\notes\\draft.md" };
    const { rerender } = render(<HomePage />);
    expect(screen.queryByText("比较差异")).not.toBeInTheDocument();
    expect(screen.queryByText("放弃更改")).not.toBeInTheDocument();

    editorTabActionsMock.showGitActions = true;
    editorTabActionsMock.tab.loadStatus = "loading";
    rerender(<HomePage />);
    expect(screen.queryByText("放弃更改")).not.toBeInTheDocument();

    editorTabActionsMock.tab = { filePath: "D:\\notes-old\\draft.md" };
    rerender(<HomePage />);
    expect(screen.queryByText("比较差异")).not.toBeInTheDocument();
    expect(screen.queryByText("放弃更改")).not.toBeInTheDocument();
  });

  it.each([
    ["unchanged", "暂无更改内容"],
    ["error", "无法检查文件更改，请稍后重试"],
  ])("标题栏放弃更改预检为 %s 时直接提示", async (state, message) => {
    diffStateMock.isOpen = false;
    editorTabActionsMock.showGitActions = true;
    editorTabActionsMock.tab = { filePath: "D:\\notes\\draft.md" };
    checkFileDiscardMock.mockResolvedValueOnce(state);
    render(<HomePage />);
    fireEvent.click(screen.getByText("放弃更改"));
    expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(checkFileDiscardMock).toHaveBeenCalledWith(
      "D:\\notes",
      "D:\\notes\\draft.md",
      expect.anything(),
    );
    expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
    expect(discardFileChangesMock).not.toHaveBeenCalled();
  });

  it("切换文件后忽略旧的放弃检查结果", async () => {
    diffStateMock.isOpen = false;
    editorTabActionsMock.showGitActions = true;
    editorTabActionsMock.tab = { filePath: "D:\\notes\\draft.md" };
    let finish!: (value: string) => void;
    checkFileDiscardMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<HomePage />);
    fireEvent.click(screen.getByText("放弃更改"));
    editorTabActionsMock.tab = { filePath: "D:\\notes\\other.md" };
    rerender(<HomePage />);
    await act(async () => finish("changed"));
    expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
    expect(discardFileChangesMock).not.toHaveBeenCalled();
  });

  it("通过标签页比较差异，确认放弃时仍只处理点击时的文件", async () => {
    diffStateMock.isOpen = false;
    diffStateMock.newContent = diffStateMock.oldContent;
    editorTabActionsMock.showGitActions = true;
    editorTabActionsMock.tab = { filePath: "D:\\notes\\draft.md" };
    discardFileChangesMock.mockResolvedValue({ success: true });
    const { rerender } = render(<HomePage />);

    fireEvent.click(screen.getByText("比较差异"));
    expect(editorTabActionsMock.handleDiff).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("放弃更改"));
    expect(
      await screen.findByText(/draft\.md.*文件将被删除/),
    ).toBeInTheDocument();
    expect(discardFileChangesMock).not.toHaveBeenCalled();

    editorTabActionsMock.tab = { filePath: "D:\\notes\\another.md" };
    rerender(<HomePage />);
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(discardFileChangesMock).toHaveBeenCalledWith(
      "D:\\notes",
      "D:\\notes\\draft.md",
      expect.anything(),
      { confirmedUntracked: true },
    );
    expect(closeDiff).not.toHaveBeenCalled();
  });

  it("renders the diff popup through the Radix dialog root", () => {
    render(<HomePage />);

    expect(screen.getByTestId("dialog-root")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "readme.md差异" }),
    ).toBeInTheDocument();
    expect(screen.getByText("DiffViewer")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "放弃当前文件更改" }),
    ).toBeInTheDocument();
  });

  it("shows the discard tooltip on hover without opening it on dialog focus", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      vi.fn().mockImplementation(() => ({
        observe: vi.fn(),
        unobserve: vi.fn(),
        disconnect: vi.fn(),
      })),
    );
    render(<HomePage />);
    const button = screen.getByRole("button", { name: "放弃当前文件更改" });

    act(() => button.focus());
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("data-state", "closed");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    fireEvent.pointerMove(button, { pointerType: "mouse" });
    await waitFor(() => {
      expect(screen.getByRole("tooltip")).toHaveTextContent("放弃更改");
    });
  });

  it("uses the shared drag handle and all resize handles", () => {
    render(<HomePage />);

    expect(document.querySelector("[data-dialog-drag-handle]")).not.toBeNull();
    expect(
      document.querySelectorAll("[data-dialog-resize-handle]"),
    ).toHaveLength(8);
  });

  it.each(["closed", "staged"] as const)(
    "dismisses stale discard confirmation when the diff is %s",
    (change) => {
      const { rerender } = render(<HomePage />);
      fireEvent.click(screen.getByRole("button", { name: "放弃当前文件更改" }));
      expect(screen.getByText("确认放弃更改")).toBeInTheDocument();
      if (change === "closed") diffStateMock.isOpen = false;
      else diffStateMock.source = "staged";
      rerender(<HomePage />);
      expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
      expect(discardFileChangesMock).not.toHaveBeenCalled();
    },
  );

  it("does not offer to discard hidden worktree edits from an index diff", () => {
    diffStateMock.source = "staged";
    render(<HomePage />);
    expect(
      screen.queryByRole("button", { name: "放弃当前文件更改" }),
    ).not.toBeInTheDocument();
  });

  it("hides mutable actions for history diff popups", () => {
    diffStateMock.source = "history";

    render(<HomePage />);

    expect(
      screen.queryByRole("button", { name: "放弃当前文件更改" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "将差异移到右侧面板" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();
  });

  it("shows a no-change toast without confirming when diff contents are equal", async () => {
    diffStateMock.oldContent = "# same";
    diffStateMock.newContent = "# same";

    render(<HomePage />);

    fireEvent.click(screen.getByRole("button", { name: "放弃当前文件更改" }));

    expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
    expect(discardFileChangesMock).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.getByText("暂无更改内容")).toBeInTheDocument();
    });
    expect(
      within(screen.getByTestId("dialog-root")).queryByRole("status"),
    ).not.toBeInTheDocument();
  });

  it("shows an error after confirming discard when discard fails", async () => {
    render(<HomePage />);

    fireEvent.click(screen.getByRole("button", { name: "放弃当前文件更改" }));
    fireEvent.click(screen.getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(discardFileChangesMock).toHaveBeenCalled();
    });
    expect(screen.getByText("放弃更改失败")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("dialog-root")).queryByRole("status"),
    ).not.toBeInTheDocument();
  });

  it("shows a no-change toast after confirming discard when discard reports no changes", async () => {
    discardFileChangesMock.mockResolvedValue({
      success: true,
      noChanges: true,
    });

    render(<HomePage />);

    fireEvent.click(screen.getByRole("button", { name: "放弃当前文件更改" }));
    fireEvent.click(screen.getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(discardFileChangesMock).toHaveBeenCalled();
    });
    expect(screen.getByText("暂无更改内容")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("dialog-root")).queryByRole("status"),
    ).not.toBeInTheDocument();
    expect(closeDiff).not.toHaveBeenCalled();
  });

  it("forces discard when the popup is already displaying different contents", async () => {
    discardFileChangesMock.mockResolvedValue({ success: true });

    render(<HomePage />);

    fireEvent.click(screen.getByRole("button", { name: "放弃当前文件更改" }));
    fireEvent.click(screen.getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(discardFileChangesMock).toHaveBeenCalledWith(
        "D:\\notes",
        "D:\\notes\\readme.md",
        expect.anything(),
        { skipChangeCheck: true },
      );
    });
    expect(closeDiff).toHaveBeenCalled();
  });

  it("keeps the diff popup open until the confirmed discard succeeds", async () => {
    discardFileChangesMock.mockResolvedValue({ success: true });
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    render(<HomePage />);

    fireEvent.click(screen.getByRole("button", { name: "放弃当前文件更改" }));
    now.mockReturnValue(1_200);
    act(() => dialogRootStateMock.onOpenChange?.(false));

    expect(closeDiff).not.toHaveBeenCalled();
    expect(screen.getByText("确认放弃更改")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "readme.md差异" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() => expect(discardFileChangesMock).toHaveBeenCalled());
    expect(closeDiff).toHaveBeenCalledTimes(1);
    now.mockRestore();
  });

  it("renders a diff toast from the shared toast event", async () => {
    diffStateMock.isOpen = false;

    render(<HomePage />);

    window.dispatchEvent(
      new CustomEvent(DIFF_TOAST_EVENT, {
        detail: { message: "暂无更改内容" },
      }),
    );

    await waitFor(() => {
      expect(screen.getByText("暂无更改内容")).toBeInTheDocument();
    });
  });

  it("renders an app toast from the shared toast event", async () => {
    diffStateMock.isOpen = false;

    render(<HomePage />);

    window.dispatchEvent(
      new CustomEvent(APP_TOAST_EVENT, {
        detail: {
          message: "“daily.md”已存在，请使用其他名称",
          variant: "error",
        },
      }),
    );

    await waitFor(() => {
      expect(
        screen.getByText("“daily.md”已存在，请使用其他名称"),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("status")).toHaveClass(
      "app-toast",
      "top-14",
      "max-w-[320px]",
      "px-2.5",
      "py-2",
    );
    expect(screen.getByRole("status")).toHaveAttribute("data-variant", "error");
  });

  it("renders app toasts at the document root above editor surfaces", async () => {
    diffStateMock.isOpen = false;
    const container = document.createElement("div");
    document.body.append(container);

    render(<HomePage />, { container });

    window.dispatchEvent(
      new CustomEvent(APP_TOAST_EVENT, {
        detail: { message: "操作失败", variant: "error" },
      }),
    );

    const toast = await screen.findByRole("status");
    expect(toast.parentElement).toBe(document.body);
    expect(container).not.toContainElement(toast);
  });
});
