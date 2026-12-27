import { Profiler } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render as baseRender,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DragResizeProvider } from "@/components/drag-resize-provider";
import { CodeResult } from "@/types";
import { useUIStore } from "@/store/ui.store";
import { notifyGitStatusChange } from "../lib/git-status-change";
import { GitPanel } from "./git-panel";

const render = (
  ui: Parameters<typeof baseRender>[0],
  options?: Parameters<typeof baseRender>[1],
) =>
  baseRender(ui, {
    ...options,
    wrapper: ({ children }) => (
      <DragResizeProvider debounceMs={0}>{children}</DragResizeProvider>
    ),
  });

const electronMocks = vi.hoisted(() => ({
  getEditor: vi.fn(),
  flushGitWorkingTree: vi.fn(),
  detectGitRepo: vi.fn(),
  getBranches: vi.fn(),
  switchBranch: vi.fn(),
  createBranch: vi.fn(),
  renameBranch: vi.fn(),
  deleteBranch: vi.fn(),
  getGitStatus: vi.fn(),
  addFilesToStaging: vi.fn(),
  unstageFiles: vi.fn(),
  commitChanges: vi.fn(),
  pushToRemote: vi.fn(),
  pullFromRemote: vi.fn(),
  discardWorkingTreeFiles: vi.fn(),
  openFile: vi.fn(),
  refreshCurrentWorkspace: vi.fn(),
  getFileHeadContent: vi.fn(),
  getCommitHistory: vi.fn(),
  getCommitDetail: vi.fn(),
  getCommitFileContent: vi.fn(),
}));

const treeStoreMock = vi.hoisted(() => ({
  treeRoot: { key: "/notes", title: "notes" },
  setSelectedKey: vi.fn(),
  expandedKeys: new Set<string>(),
  setExpandedKeys: vi.fn(),
}));

const diffStoreMock = vi.hoisted(() => ({
  isOpen: false,
  openDiff: vi.fn(),
  closeDiff: vi.fn(),
  updateContent: vi.fn(),
}));

vi.mock("@/features/editor/lib/git-working-tree", () => ({
  flushGitWorkingTree: electronMocks.flushGitWorkingTree,
}));

vi.mock("@/hooks/use-electron", () => ({
  useElectron: () => electronMocks,
}));

vi.mock("@/store/tree.store", () => ({
  useTreeStore: <T,>(selector: (state: typeof treeStoreMock) => T) =>
    selector(treeStoreMock),
}));

vi.mock("@/store/editor.store", () => ({
  useEditorStore: {
    getState: electronMocks.getEditor,
  },
}));

vi.mock("@/store/diff.store", () => ({
  useDiffStore: Object.assign(
    <T,>(selector: (state: typeof diffStoreMock) => T) =>
      selector(diffStoreMock),
    { getState: () => diffStoreMock },
  ),
}));

describe("GitPanel", () => {
  const expectTooltipContent = async (label: string) => {
    const tips = await screen.findAllByText(label);
    expect(
      tips.some(
        (tip) =>
          tip instanceof HTMLElement &&
          tip.classList.contains("git-panel-tooltip__content"),
      ),
    ).toBe(true);
  };

  beforeEach(() => {
    vi.resetAllMocks();
    electronMocks.getEditor.mockReturnValue({
      filePath: "/notes/changed.md",
      panelGroups: [],
    });
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        readFile: vi.fn().mockResolvedValue("working tree content"),
      },
    });
    treeStoreMock.treeRoot = { key: "/notes", title: "notes" };
    treeStoreMock.expandedKeys = new Set<string>();
    electronMocks.flushGitWorkingTree.mockResolvedValue(true);
    electronMocks.detectGitRepo.mockResolvedValue({
      code: CodeResult.Success,
      data: { isGitRepo: true },
    });
    electronMocks.getBranches.mockResolvedValue({
      code: CodeResult.Success,
      data: [{ name: "main", current: true }],
    });
    electronMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [],
        ahead: 1,
        behind: 0,
        created: [],
        not_added: ["new.md"],
        modified: ["changed.md"],
        deleted: ["removed.md"],
        renamed: [],
        staged: [],
        conflicted: [],
      },
    });
    electronMocks.discardWorkingTreeFiles.mockResolvedValue({
      code: CodeResult.Success,
    });
    electronMocks.addFilesToStaging.mockResolvedValue({
      code: CodeResult.Success,
    });
    electronMocks.unstageFiles.mockResolvedValue({
      code: CodeResult.Success,
    });
    electronMocks.pushToRemote.mockResolvedValue({ code: CodeResult.Success });
    electronMocks.refreshCurrentWorkspace.mockResolvedValue(undefined);
    electronMocks.openFile.mockResolvedValue(undefined);
    electronMocks.getCommitHistory.mockResolvedValue({
      code: CodeResult.Success,
      data: [
        {
          hash: "1111111111111111111111111111111111111111",
          shortHash: "1111111",
          subject: "feat: add git history",
          authorName: "qiuweikang",
          authorEmail: "qiuweikang@example.com",
          date: "2026-07-01T10:00:00+08:00",
        },
      ],
    });
    electronMocks.getCommitDetail.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        hash: "1111111111111111111111111111111111111111",
        shortHash: "1111111",
        parents: ["0000000000000000000000000000000000000000"],
        authorName: "qiuweikang",
        authorEmail: "qiuweikang@example.com",
        committerName: "qiuweikang",
        committerEmail: "qiuweikang@example.com",
        date: "2026-07-01T10:00:00+08:00",
        subject: "feat: add git history",
        body: "feat: add git history",
        files: [
          {
            path: "src/renderer/src/features/git/components/git-panel.tsx",
            status: "M",
            additions: 12,
            deletions: 3,
          },
        ],
      },
    });
    electronMocks.getCommitFileContent.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        oldContent: "old content",
        newContent: "new content",
      },
    });
    electronMocks.getFileHeadContent.mockImplementation(
      async (_dirPath: string, _filePath: string, source = "HEAD") => ({
        code: CodeResult.Success,
        data: source === "INDEX" ? "index content" : "head content",
      }),
    );
  });

  afterEach(() => {
    cleanup();
    diffStoreMock.isOpen = false;
    useUIStore.setState({ isSettingsOpen: false });
  });

  it("loops Git focus, defers Escape to the front dialog and restores the opener", async () => {
    const onClose = vi.fn();
    const panel = (open: boolean) => (
      <>
        <button>打开面板</button>
        <GitPanel isOpen={open} onClose={onClose} />
      </>
    );
    const { rerender } = render(panel(false));
    const opener = screen.getByText("打开面板");
    opener.focus();
    rerender(panel(true));
    await screen.findByText("changed.md");
    const first = screen.getByRole("button", { name: "关闭" });
    const last = screen.getByRole("button", { name: "提交并推送" });
    first.focus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Escape", keyCode: 229 });
    diffStoreMock.isOpen = true;
    rerender(panel(true));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    rerender(panel(false));
    expect(opener).toHaveFocus();
  });

  it("closes the Git portal and comparison on navigation to settings", async () => {
    const onClose = vi.fn();
    render(<GitPanel isOpen onClose={onClose} />);
    await screen.findByText("changed.md");
    diffStoreMock.closeDiff.mockClear();
    act(() => useUIStore.setState({ isSettingsOpen: true }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(diffStoreMock.closeDiff).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uses responsive shared geometry for the main Git surface", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    const dialog = document.querySelector<HTMLElement>(
      '[data-git-dialog="main"]',
    );
    expect(dialog).toHaveClass(
      "h-[min(82vh,calc(100vh-32px))]",
      "max-h-none",
      "w-[min(680px,calc(100vw-32px))]",
      "max-w-none",
      "border",
    );
    expect(dialog?.style.backgroundColor).toBe(
      "color-mix(in srgb, var(--bg-tertiary) 56%, var(--bg-primary))",
    );
    expect(dialog?.style.borderColor).toBe(
      "color-mix(in srgb, var(--border-color) 84%, var(--text-muted))",
    );
    expect(dialog?.style.boxShadow).toBe("0 8px 8px rgb(0 0 0 / 38%)");
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby", "git-panel-title");
    expect(
      dialog?.querySelector("[data-dialog-drag-handle]"),
    ).toBeInTheDocument();
    expect(
      dialog?.querySelectorAll("[data-dialog-resize-handle]"),
    ).toHaveLength(8);
  });

  it("anchors drag coordinates to the viewport instead of the centered flex layout", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    expect(
      document.querySelector<HTMLElement>('[data-git-dialog="main"]'),
    ).toHaveClass(
      "fixed",
      "left-1/2",
      "top-1/2",
      "-translate-x-1/2",
      "-translate-y-1/2",
    );
  });

  it("keeps the main Git surface stable while file status is loading", () => {
    electronMocks.detectGitRepo.mockReturnValueOnce(
      new Promise(() => undefined),
    );

    render(<GitPanel isOpen onClose={vi.fn()} />);

    expect(
      screen.getByRole("status").closest('[data-git-dialog="main"]'),
    ).toHaveClass(
      "h-[min(82vh,calc(100vh-32px))]",
      "w-[min(680px,calc(100vw-32px))]",
    );
    expect(document.querySelector('[data-git-dialog="loading"]')).toBeNull();
  });

  it("keeps the non-repository surface compact but viewport safe", async () => {
    electronMocks.detectGitRepo.mockResolvedValueOnce({
      code: CodeResult.Success,
      data: { isGitRepo: false },
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    await waitFor(() => {
      expect(
        document.querySelector('[data-git-dialog="not-repository"]'),
      ).toBeInTheDocument();
    });
    expect(
      document.querySelector('[data-git-dialog="not-repository"]'),
    ).toHaveClass(
      "w-[calc(100vw-32px)]",
      "max-w-[400px]",
      "max-h-[calc(100vh-32px)]",
    );
  });

  it("keeps a pending push locked across reopening and isolates it from the next workspace", async () => {
    let finish!: (result: unknown) => void;
    electronMocks.pushToRemote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    fireEvent.click(screen.getByRole("button", { name: "推送" }));
    rerender(<GitPanel isOpen={false} onClose={vi.fn()} />);
    rerender(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    expect(screen.getByRole("button", { name: "推送" })).toBeDisabled();
    expect(
      screen.getByRole("status", { name: "Git 操作进行中" }),
    ).toBeInTheDocument();
    treeStoreMock.treeRoot = { key: "/other", title: "other" };
    rerender(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    expect(screen.getByRole("button", { name: "推送" })).toBeEnabled();
    await act(async () => finish({ code: CodeResult.Success }));
    expect(screen.queryByText("推送成功")).not.toBeInTheDocument();
    expect(electronMocks.getGitStatus).toHaveBeenCalledTimes(3);
  });

  it("ignores delayed repository detection after re-opening the same directory", async () => {
    let finish!: (result: unknown) => void;
    electronMocks.detectGitRepo.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(<GitPanel isOpen onClose={vi.fn()} />);
    rerender(<GitPanel isOpen={false} onClose={vi.fn()} />);
    rerender(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    await act(async () =>
      finish({ code: CodeResult.Success, data: { isGitRepo: false } }),
    );
    expect(screen.getByText("changed.md")).toBeInTheDocument();
  });

  it("distinguishes detection failure from an uninitialized repository", async () => {
    electronMocks.detectGitRepo.mockRejectedValueOnce(new Error("unavailable"));
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("无法检测 Git 仓库");
    expect(
      screen.queryByText("请先初始化 Git 仓库或克隆一个仓库"),
    ).not.toBeInTheDocument();
  });

  it("keeps push and history available without using root paths in a nested folder", async () => {
    electronMocks.detectGitRepo.mockResolvedValueOnce({
      code: CodeResult.Success,
      data: { isGitRepo: true, isSubdirectory: true },
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText(/当前工作区是仓库子目录/);
    expect(screen.queryByText("changed.md")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "推送" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "提交" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "查看 Git 历史" }));
    fireEvent.click(await screen.findByText("feat: add git history"));
    await screen.findByText(
      "src/renderer/src/features/git/components/git-panel.tsx",
    );
    expect(
      screen.queryByRole("button", { name: "打开 changed.md" }),
    ).not.toBeInTheDocument();
  });

  it("retains changes if branch enumeration fails", async () => {
    electronMocks.getBranches.mockRejectedValueOnce(new Error("unavailable"));
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    expect(await screen.findByText(/分支列表加载失败/)).toBeInTheDocument();
    expect(
      screen.getByLabelText("管理分支，当前分支 main"),
    ).toBeInTheDocument();
  });

  it("restores default Git geometry after reopening", async () => {
    const { rerender } = render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    const dialog = document.querySelector<HTMLElement>(
      '[data-git-dialog="main"]',
    );
    expect(dialog).not.toBeNull();
    dialog!.style.width = "540px";
    dialog!.style.left = "32px";

    rerender(<GitPanel isOpen={false} onClose={vi.fn()} />);
    rerender(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    const reopened = document.querySelector<HTMLElement>(
      '[data-git-dialog="main"]',
    );
    expect(reopened?.style.width).toBe("");
    expect(reopened?.style.left).toBe("");
  });

  it("renders at the document root above body-mounted editor surfaces", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const { unmount } = render(<GitPanel isOpen onClose={vi.fn()} />, {
      container,
    });

    try {
      await screen.findByText("changed.md");

      expect(container).toBeEmptyDOMElement();
    } finally {
      unmount();
      container.remove();
    }
  });

  it("keeps Git detection and file status in loading states while opening", async () => {
    const { rerender } = render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");

    let resolveGitRepo: (value: unknown) => void;
    let resolveGitStatus: (value: unknown) => void;
    electronMocks.detectGitRepo.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGitRepo = resolve;
        }),
    );
    electronMocks.getGitStatus.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGitStatus = resolve;
        }),
    );

    rerender(<GitPanel isOpen={false} onClose={vi.fn()} />);
    rerender(<GitPanel isOpen onClose={vi.fn()} />);

    await waitFor(() => {
      expect(document.querySelector('[role="status"]')).toBeInTheDocument();
    });
    expect(screen.queryByText("正在检查 Git 仓库...")).not.toBeInTheDocument();
    expect(screen.queryByText("当前目录不是 Git 仓库")).not.toBeInTheDocument();

    resolveGitRepo!({
      code: CodeResult.Success,
      data: { isGitRepo: true },
    });

    await waitFor(() => {
      expect(document.querySelector('[role="status"]')).toBeInTheDocument();
    });
    expect(
      screen.queryByText("正在加载 Git 文件状态..."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("无更改")).not.toBeInTheDocument();

    resolveGitStatus!({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: ["changed.md"],
        deleted: [],
        renamed: [],
        staged: [],
        conflicted: [],
      },
    });

    expect(await screen.findByText("changed.md")).toBeInTheDocument();
  });

  it("keeps the changes list visible while refreshing Git status", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");

    let resolveStatus: (value: unknown) => void;
    electronMocks.getGitStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    );

    fireEvent.click(screen.getAllByLabelText("放弃更改")[0]);
    fireEvent.click(await screen.findByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(electronMocks.getGitStatus).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText("changed.md")).toBeInTheDocument();
    expect(
      screen.getByRole("status", { name: "正在刷新文件状态" }),
    ).toBeInTheDocument();

    resolveStatus!({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: [],
        deleted: [],
        renamed: [],
        staged: [],
        conflicted: [],
      },
    });

    expect(await screen.findByText("无更改")).toBeInTheDocument();
  });

  it.each([
    ["拉取", electronMocks.pullFromRemote],
    ["推送", electronMocks.pushToRemote],
    ["提交", electronMocks.commitChanges],
    ["提交并推送", electronMocks.commitChanges],
  ])(
    "shows a matching loader and overlay while %s is pending",
    async (label, operation) => {
      let resolveOperation: (value: { code: CodeResult }) => void;
      operation.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOperation = resolve;
          }),
      );

      render(<GitPanel isOpen onClose={vi.fn()} />);

      await screen.findByText("changed.md");
      const button = screen.getByRole("button", { name: label });
      expect(button.querySelector("svg")).toBeInTheDocument();

      fireEvent.click(button);

      expect(button).toHaveAttribute("aria-busy", "true");
      expect(
        screen.getByRole("status", { name: "Git 操作进行中" }),
      ).toBeInTheDocument();

      await waitFor(() => expect(operation).toHaveBeenCalledOnce());
      resolveOperation!({ code: CodeResult.Success });

      await waitFor(() => {
        expect(button).toHaveAttribute("aria-busy", "false");
      });
      expect(
        screen.queryByRole("status", { name: "Git 操作进行中" }),
      ).not.toBeInTheDocument();
    },
  );

  it.each([
    ["拉取", electronMocks.pullFromRemote],
    ["提交", electronMocks.commitChanges],
    ["提交并推送", electronMocks.commitChanges],
  ])("stops %s when the editor cannot save", async (label, operation) => {
    electronMocks.flushGitWorkingTree.mockResolvedValue(false);
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    fireEvent.click(screen.getByRole("button", { name: label }));
    await screen.findByText(/文档尚未保存/);
    expect(operation).not.toHaveBeenCalled();
    expect(electronMocks.pushToRemote).not.toHaveBeenCalled();
  });

  it("reports row staging errors without starting another save on repeat click", async () => {
    let finish!: (result: unknown) => void;
    electronMocks.addFilesToStaging.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    const checkbox = screen.getAllByTitle("暂存更改")[0];
    fireEvent.click(checkbox);
    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(electronMocks.addFilesToStaging).toHaveBeenCalledOnce(),
    );
    expect(electronMocks.flushGitWorkingTree).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "提交" })).toBeDisabled();
    finish({ code: CodeResult.Fail, message: "暂存失败，仓库正在被占用" });
    await screen.findByText("暂存失败，仓库正在被占用");
    expect(screen.getByRole("button", { name: "提交" })).toBeEnabled();
    expect(electronMocks.getGitStatus).toHaveBeenCalledOnce();
  });

  it("blocks staging a file when its pending write fails", async () => {
    electronMocks.flushGitWorkingTree.mockResolvedValue(false);
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    fireEvent.click(screen.getAllByTitle("暂存更改")[0]);
    await screen.findByText(/文档尚未保存/);
    expect(electronMocks.flushGitWorkingTree).toHaveBeenCalledWith("/notes", [
      "changed.md",
    ]);
    expect(electronMocks.addFilesToStaging).not.toHaveBeenCalled();
  });

  it("loads file status while the independent branch request is still pending", async () => {
    let resolveBranches: (value: unknown) => void;
    electronMocks.getBranches.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBranches = resolve;
        }),
    );

    render(<GitPanel isOpen onClose={vi.fn()} />);

    expect(await screen.findByText("changed.md")).toBeInTheDocument();
    expect(electronMocks.getGitStatus).toHaveBeenCalledOnce();
    resolveBranches!({
      code: CodeResult.Success,
      data: [{ name: "main", current: true }],
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "推送" })).toBeEnabled(),
    );
  });

  it("keeps a successful local commit when push fails and retries only the push", async () => {
    let resolvePush: (value: unknown) => void;
    electronMocks.commitChanges.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePush = resolve;
        }),
    );
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    electronMocks.getGitStatus.mockResolvedValueOnce({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "",
        files: [],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: [],
        deleted: [],
        renamed: [],
        staged: [],
        conflicted: [],
      },
    });
    const messageInput = screen.getByPlaceholderText(
      "提交信息（留空将自动生成）...",
    );
    fireEvent.change(messageInput, { target: { value: "fix: update notes" } });
    fireEvent.click(screen.getByRole("button", { name: "提交并推送" }));

    await waitFor(() =>
      expect(electronMocks.commitChanges).toHaveBeenCalledOnce(),
    );
    expect(electronMocks.commitChanges).toHaveBeenCalledWith(
      "/notes",
      expect.objectContaining({ push: true }),
    );
    expect(electronMocks.pushToRemote).not.toHaveBeenCalled();
    expect(screen.getByText("正在提交并推送到远程…")).toBeInTheDocument();
    // 两个阶段之间不扫描状态，推送直接接在本地提交之后。
    expect(electronMocks.getGitStatus).toHaveBeenCalledTimes(1);

    resolvePush!({
      code: CodeResult.Fail,
      committed: true,
      message: "提交成功，但推送失败：network unavailable",
    });
    expect(
      await screen.findByText("提交成功，但推送失败：network unavailable"),
    ).toBeInTheDocument();
    expect(messageInput).toHaveValue("");
    expect(await screen.findByText("无更改")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "推送" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "推送" }));
    expect(await screen.findByText("推送成功")).toBeInTheDocument();
    expect(electronMocks.pushToRemote).toHaveBeenCalledOnce();
    expect(electronMocks.commitChanges).toHaveBeenCalledOnce();
  });

  it("retries a failed initial status instead of reporting a clean workspace", async () => {
    electronMocks.getGitStatus.mockResolvedValueOnce({ code: CodeResult.Fail });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "文件状态刷新失败",
    );
    expect(screen.queryByText("无更改")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "提交" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("changed.md");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(electronMocks.detectGitRepo).toHaveBeenCalledOnce();
  });

  it("keeps push success visible when the following status refresh fails", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    let rejectStatus: (error: Error) => void;
    electronMocks.getGitStatus.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectStatus = reject;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "推送" }));
    expect(await screen.findByText("推送成功")).toBeInTheDocument();
    expect(screen.getByText("正在更新文件状态…")).toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: "Git 操作进行中" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "推送" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "提交" })).toBeDisabled();
    expect(screen.getByLabelText("提交信息")).not.toHaveAttribute("readonly");
    rejectStatus!(new Error("status unavailable"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "文件状态刷新失败",
    );
    expect(screen.getByText("推送成功")).toBeInTheDocument();
    expect(screen.queryByText("推送失败")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "推送" })).toBeDisabled();
    expect(screen.getByText("changed.md").closest("[inert]")).not.toBeNull();
  });

  it("releases the combined operation before a slow status scan finishes", async () => {
    electronMocks.commitChanges.mockResolvedValueOnce({
      code: CodeResult.Success,
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    electronMocks.getGitStatus.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "提交并推送" }));
    await screen.findByText("提交并推送成功");
    expect(
      screen.queryByRole("status", { name: "Git 操作进行中" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("status", { name: "正在刷新文件状态" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "提交并推送" })).toBeDisabled();
    expect(electronMocks.getGitStatus).toHaveBeenCalledTimes(2);
    expect(electronMocks.pushToRemote).not.toHaveBeenCalled();
  });

  it("does not let a previous notification expire a more recent push error", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    vi.useFakeTimers();
    try {
      const push = screen.getByRole("button", { name: "推送" });
      await act(async () => {
        fireEvent.click(push);
      });
      expect(screen.getByText("推送成功")).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(2500));
      electronMocks.pushToRemote.mockResolvedValueOnce({
        code: CodeResult.Fail,
        message: "请核对远程分支再重试",
      });
      await act(async () => {
        fireEvent.click(push);
      });
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "请核对远程分支再重试",
      );
      act(() => vi.advanceTimersByTime(5000));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not push when the local commit fails", async () => {
    electronMocks.commitChanges.mockResolvedValue({
      code: CodeResult.Fail,
      message: "commit hook failed",
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    const input = screen.getByLabelText("提交信息");
    const initial = await electronMocks.getGitStatus.mock.results[0].value;
    electronMocks.getGitStatus.mockResolvedValueOnce({
      ...initial,
      data: { ...initial.data, staged: ["changed.md"] },
    });
    fireEvent.change(input, { target: { value: "keep draft" } });
    fireEvent.click(screen.getByRole("button", { name: "提交并推送" }));
    expect(await screen.findByText("commit hook failed")).toBeInTheDocument();
    expect(input).toHaveValue("keep draft");
    expect(await screen.findByTitle("取消暂存")).toBeChecked();
    expect(electronMocks.getGitStatus).toHaveBeenCalledTimes(2);
    expect(electronMocks.pushToRemote).not.toHaveBeenCalled();
  });

  it("disables push when there is no local commit to push", async () => {
    electronMocks.getGitStatus.mockResolvedValueOnce({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: [],
        deleted: [],
        renamed: [],
        staged: [],
        conflicted: [],
      },
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("无更改");
    const pushButton = screen.getByRole("button", { name: "推送" });

    expect(pushButton).toBeDisabled();
    expect(pushButton).toHaveAttribute("title", "没有可推送的提交");
  });

  it("uses optically balanced icons for commit footer actions", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");

    for (const label of ["提交", "提交并推送"]) {
      expect(
        screen.getByRole("button", { name: label }).querySelector("svg"),
      ).toHaveClass("h-4", "w-4");
    }
  });

  it("keeps the Git panel open when the discard confirmation dialog closes", async () => {
    const onClose = vi.fn();
    render(<GitPanel isOpen onClose={onClose} />);

    await screen.findByText("changed.md");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "提交" })).not.toBeDisabled();
    });
    fireEvent.click(screen.getAllByLabelText("放弃更改")[0]);

    expect(await screen.findByText("确认放弃更改")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    await waitFor(() => {
      expect(screen.queryByText("确认放弃更改")).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
  });

  it("refreshes the active workspace only after saving and switching branches", async () => {
    electronMocks.getBranches.mockResolvedValue({
      code: CodeResult.Success,
      data: [
        { name: "main", current: true },
        { name: "next", current: false },
      ],
    });
    electronMocks.switchBranch.mockResolvedValue({ code: CodeResult.Success });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    fireEvent.click(screen.getByTitle("管理分支"));
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    await waitFor(() =>
      expect(electronMocks.refreshCurrentWorkspace).toHaveBeenCalledWith(
        "/notes",
      ),
    );
    expect(electronMocks.flushGitWorkingTree).toHaveBeenCalledBefore(
      electronMocks.switchBranch,
    );
    expect(electronMocks.switchBranch).toHaveBeenCalledBefore(
      electronMocks.refreshCurrentWorkspace,
    );
  });

  it("does not switch or show a toast when selecting the current branch", async () => {
    electronMocks.getBranches.mockResolvedValue({
      code: CodeResult.Success,
      data: [
        { name: "develop", current: true },
        { name: "main", current: false },
      ],
    });
    const onClose = vi.fn();
    render(<GitPanel isOpen onClose={onClose} />);

    await screen.findByText("changed.md");
    fireEvent.click(await screen.findByRole("button", { name: /develop/ }));
    const currentBranchButton = screen.getAllByRole("button", {
      name: /develop/,
    })[1];
    expect(currentBranchButton).toHaveAttribute(
      "data-selection-surface",
      "true",
    );
    expect(currentBranchButton).toHaveAttribute("data-selected", "true");
    expect(
      currentBranchButton.querySelector(".lucide-check"),
    ).not.toBeInTheDocument();
    fireEvent.click(currentBranchButton);

    expect(electronMocks.switchBranch).not.toHaveBeenCalled();
    expect(screen.queryByText("已切换到分支: develop")).not.toBeInTheDocument();
  });

  it("does not create a branch when Enter confirms an IME candidate", async () => {
    electronMocks.createBranch.mockResolvedValue({
      code: CodeResult.Success,
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    fireEvent.click(screen.getByTitle("管理分支"));
    fireEvent.click(screen.getByLabelText("创建新分支"));

    expect(
      await screen.findByRole("heading", { name: "创建并检出分支" }),
    ).toBeInTheDocument();
    const branchInput = screen.getByLabelText("分支名称");
    fireEvent.change(branchInput, { target: { value: "功能" } });
    fireEvent.keyDown(branchInput, {
      key: "Enter",
      code: "Enter",
      keyCode: 229,
      isComposing: true,
    });

    expect(electronMocks.createBranch).not.toHaveBeenCalled();
    expect(branchInput).toHaveValue("功能");
    fireEvent.keyDown(branchInput, { key: "Enter", repeat: true });
    expect(electronMocks.flushGitWorkingTree).not.toHaveBeenCalled();

    fireEvent.keyDown(branchInput, {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      isComposing: false,
    });
    fireEvent.keyDown(branchInput, { key: "Enter" });

    await waitFor(() => {
      expect(electronMocks.createBranch).toHaveBeenCalledWith("/notes", "功能");
      expect(electronMocks.createBranch).toHaveBeenCalledOnce();
      expect(electronMocks.refreshCurrentWorkspace).toHaveBeenCalledWith(
        "/notes",
      );
    });
    expect(
      screen.queryByRole("heading", { name: "创建并检出分支" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the Git panel open while interacting with the create branch dialog", async () => {
    const onClose = vi.fn();
    render(<GitPanel isOpen onClose={onClose} />);

    await screen.findByText("changed.md");
    fireEvent.click(screen.getByTitle("管理分支"));
    fireEvent.click(screen.getByLabelText("创建新分支"));

    const branchInput = await screen.findByLabelText("分支名称");
    const createBranchDialog = document.querySelector<HTMLElement>(
      '[data-git-dialog="create-branch"]',
    );
    expect(createBranchDialog).toHaveAttribute(
      "data-dialog-surface",
      "create-branch",
    );
    expect(
      createBranchDialog?.querySelector(
        ".create-branch-dialog__header .lucide-git-branch",
      ),
    ).toBeInTheDocument();
    expect(
      createBranchDialog?.querySelector(".create-branch-dialog__body"),
    ).toBeInTheDocument();
    expect(
      createBranchDialog?.querySelector(".create-branch-dialog__footer"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消" })).toHaveClass(
      "h-7",
      "min-w-[72px]",
    );
    expect(screen.getByRole("button", { name: "创建并检出" })).toHaveClass(
      "h-7",
      "min-w-[88px]",
    );
    fireEvent.click(branchInput);
    fireEvent.change(branchInput, { target: { value: "feature/new" } });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(
      screen.queryByRole("heading", { name: "创建并检出分支" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("changed.md")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the Git footer visually continuous with the main surface", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    const gitFooter = screen
      .getByRole("button", { name: "提交" })
      .closest<HTMLElement>('[data-dialog-footer="true"]');
    expect(gitFooter).toHaveClass("dialog-footer-surface");
    expect(gitFooter?.style.backgroundColor).toBe("transparent");

    fireEvent.click(screen.getByTitle("管理分支"));
    fireEvent.click(screen.getByLabelText("创建新分支"));

    expect(
      (await screen.findByRole("button", { name: "创建并检出" })).closest(
        '[data-dialog-footer="true"]',
      ),
    ).toHaveClass("dialog-footer-surface");
  });

  it("renames a branch inline without submitting during IME composition", async () => {
    electronMocks.getBranches
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: [
          { name: "develop", current: true },
          { name: "feature/旧名称", current: false },
        ],
      })
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: [
          { name: "develop", current: true },
          { name: "feature/新名称", current: false },
        ],
      });
    electronMocks.renameBranch.mockResolvedValue({
      code: CodeResult.Success,
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    fireEvent.click(screen.getByTitle("管理分支"));
    fireEvent.click(
      screen.getByRole("button", {
        name: "重命名分支 feature/旧名称",
      }),
    );

    const renameInput = screen.getByRole("textbox", {
      name: "重命名分支 feature/旧名称",
    });
    fireEvent.change(renameInput, {
      target: { value: "feature/新名称" },
    });
    fireEvent.keyDown(renameInput, {
      key: "Enter",
      code: "Enter",
      keyCode: 229,
      isComposing: true,
    });
    expect(electronMocks.renameBranch).not.toHaveBeenCalled();

    fireEvent.keyDown(renameInput, { key: "Enter", repeat: true });
    expect(electronMocks.renameBranch).not.toHaveBeenCalled();
    fireEvent.keyDown(renameInput, {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      isComposing: false,
    });

    fireEvent.keyDown(renameInput, { key: "Enter" });
    await waitFor(() => {
      expect(electronMocks.renameBranch).toHaveBeenCalledOnce();
      expect(electronMocks.renameBranch).toHaveBeenCalledWith(
        "/notes",
        "feature/旧名称",
        "feature/新名称",
      );
    });
    expect(await screen.findByText("feature/新名称")).toBeInTheDocument();
  });

  it("safely deletes non-current branches and keeps the current branch protected", async () => {
    electronMocks.getBranches
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: [
          { name: "develop", current: true },
          { name: "feature/obsolete", current: false },
        ],
      })
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: [{ name: "develop", current: true }],
      });
    electronMocks.deleteBranch.mockResolvedValue({
      code: CodeResult.Success,
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    fireEvent.click(
      screen.getByRole("button", {
        name: "管理分支，当前分支 develop",
      }),
    );

    expect(
      screen.queryByRole("button", { name: "删除分支 develop" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", {
        name: "删除分支 feature/obsolete",
      }),
    );

    expect(await screen.findByText("删除分支")).toBeInTheDocument();
    expect(
      screen.getByText("确定删除本地分支 “feature/obsolete” 吗？"),
    ).toBeInTheDocument();

    const cancelDeleteButton = screen.getByRole("button", { name: "取消" });
    fireEvent.pointerDown(cancelDeleteButton);
    expect(
      screen.getByRole("button", {
        name: "删除分支 feature/obsolete",
      }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    await waitFor(() => {
      expect(electronMocks.deleteBranch).toHaveBeenCalledWith(
        "/notes",
        "feature/obsolete",
      );
    });
    expect(screen.queryByText("feature/obsolete")).not.toBeInTheDocument();
  });

  it("collapses a file status section when clicking its disclosure header", async () => {
    const onClose = vi.fn();
    render(<GitPanel isOpen onClose={onClose} />);

    await screen.findByText("changed.md");
    expect(screen.queryByTitle("收起更改")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "收起更改" }));

    expect(screen.queryByText("changed.md")).not.toBeInTheDocument();
  });

  it.each(["main", "another"])(
    "validates an early comparison when branch metadata finishes with %s",
    async (branch) => {
      let resolveBranches!: () => void;
      let resolveFile!: () => void;
      electronMocks.getBranches.mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolveBranches = () =>
              done({
                code: CodeResult.Success,
                data: [{ name: branch, current: true }],
              });
          }),
      );
      electronMocks.getFileHeadContent.mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolveFile = () =>
              done({ code: CodeResult.Success, data: "index content" });
          }),
      );
      render(<GitPanel isOpen onClose={vi.fn()} />);
      fireEvent.click(await screen.findByText("changed.md"));
      expect(electronMocks.getFileHeadContent).toHaveBeenCalledOnce();
      await act(async () => resolveBranches());
      await act(async () => resolveFile());
      expect(diffStoreMock.openDiff).toHaveBeenCalledTimes(
        branch === "main" ? 1 : 0,
      );
    },
  );

  it("does not replace a newer Git comparison with a delayed file read", async () => {
    let resolve!: () => void;
    electronMocks.getFileHeadContent.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = () => done({ code: CodeResult.Success, data: "older" });
        }),
    );
    render(<GitPanel isOpen onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText("changed.md"));
    fireEvent.click(screen.getByText("removed.md"));
    await waitFor(() => expect(diffStoreMock.openDiff).toHaveBeenCalledOnce());
    resolve();
    await new Promise((done) => setTimeout(done, 0));
    expect(diffStoreMock.openDiff).toHaveBeenCalledOnce();
    expect(diffStoreMock.openDiff.mock.calls[0][0]).toBe("removed.md");
  });

  it("reserves row activation for the row itself and preserves native keyboard actions", async () => {
    const user = userEvent.setup();
    render(<GitPanel isOpen onClose={vi.fn()} />);
    const row = (await screen.findByText("changed.md")).closest<HTMLElement>(
      '[role="button"]',
    )!;
    within(row).getByRole("checkbox").focus();
    await user.keyboard(" ");
    await waitFor(() =>
      expect(electronMocks.addFilesToStaging).toHaveBeenCalledWith("/notes", [
        "changed.md",
      ]),
    );
    within(row).getByRole("button", { name: "打开文件" }).focus();
    await user.keyboard("{Enter}");
    expect(electronMocks.openFile).toHaveBeenCalledWith("/notes/changed.md");
    expect(diffStoreMock.openDiff).not.toHaveBeenCalled();
    row.focus();
    await user.keyboard("{Enter}");
    expect(diffStoreMock.openDiff).toHaveBeenCalledOnce();
  });

  it("uses an intentionally emptied editor buffer for an unstaged comparison", async () => {
    electronMocks.getEditor.mockReturnValue({
      panelGroups: [
        {
          tabs: [
            { filePath: "/notes/changed.md", loadStatus: "ready", content: "" },
          ],
        },
      ],
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText("changed.md"));
    await waitFor(() =>
      expect(diffStoreMock.openDiff).toHaveBeenCalledWith(
        "changed.md",
        "index content",
        "",
        expect.objectContaining({ source: "worktree" }),
      ),
    );
    expect(window.electronAPI.readFile).not.toHaveBeenCalled();
  });

  it("does not turn an unavailable index version into an empty file", async () => {
    electronMocks.getFileHeadContent.mockResolvedValueOnce({
      code: CodeResult.Fail,
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText("changed.md"));
    await screen.findByText("加载文件差异失败");
    expect(diffStoreMock.openDiff).not.toHaveBeenCalled();
  });

  it("opens an unstaged diff between the index and working tree", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);

    fireEvent.click(await screen.findByText("changed.md"));

    await waitFor(() => {
      expect(electronMocks.getFileHeadContent).toHaveBeenCalledWith(
        "/notes",
        "changed.md",
        "INDEX",
      );
      expect(diffStoreMock.openDiff).toHaveBeenCalledWith(
        "changed.md",
        "index content",
        "working tree content",
        { source: "worktree", oldTitle: "暂存区", newTitle: "工作区" },
      );
    });
  });

  it.each(["staged", "modified", "added", "deleted"] as const)(
    "previews %s image changes from the correct Git versions",
    async (kind) => {
      const filePath = "icon.ico";
      const head = "data:image/x-icon;base64,aGVhZA==";
      const index = "data:image/x-icon;base64,aW5kZXg=";
      const working = "data:image/x-icon;base64,d29yaw==";
      window.electronAPI.loadImageAsDataUrl = vi
        .fn()
        .mockResolvedValue(working);
      electronMocks.getGitStatus.mockResolvedValue({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "",
          files: [],
          ahead: 0,
          behind: 0,
          created: [],
          renamed: [],
          conflicted: [],
          not_added: kind === "added" ? [filePath] : [],
          staged: kind === "staged" ? [filePath] : [],
          modified: kind === "modified" ? [filePath] : [],
          deleted: kind === "deleted" ? [filePath] : [],
        },
      });
      electronMocks.getFileHeadContent.mockImplementation(
        async (_dir: string, _path: string, source: string) =>
          kind === "added"
            ? { code: CodeResult.Fail }
            : {
                code: CodeResult.Success,
                data: source === "HEAD" ? head : index,
              },
      );
      render(<GitPanel isOpen onClose={vi.fn()} />);
      fireEvent.click(await screen.findByText(filePath));
      await waitFor(() =>
        expect(diffStoreMock.openDiff).toHaveBeenCalledWith(
          filePath,
          kind === "staged" ? head : kind === "added" ? "" : index,
          kind === "staged" ? index : kind === "deleted" ? "" : working,
          {
            oldTitle: kind === "staged" ? "HEAD" : "暂存区",
            newTitle: kind === "staged" ? "暂存区" : "工作区",
            source: kind === "staged" ? "staged" : "worktree",
          },
        ),
      );
      expect(window.electronAPI.readFile).not.toHaveBeenCalled();
      if (kind === "staged" || kind === "deleted")
        expect(window.electronAPI.loadImageAsDataUrl).not.toHaveBeenCalled();
    },
  );

  it("opens a staged diff between HEAD and the index", async () => {
    electronMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [
          {
            path: "partially-staged.md",
            index: "M",
            working_dir: "M",
          },
        ],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: ["partially-staged.md"],
        deleted: [],
        renamed: [],
        staged: ["partially-staged.md"],
        conflicted: [],
      },
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    const stagedSection = (
      await screen.findByRole("button", { name: "收起已暂存的更改" })
    ).closest("section");
    expect(stagedSection).not.toBeNull();
    fireEvent.click(
      within(stagedSection as HTMLElement).getByText("partially-staged.md"),
    );

    await waitFor(() => {
      expect(electronMocks.getFileHeadContent).toHaveBeenCalledWith(
        "/notes",
        "partially-staged.md",
        "HEAD",
      );
      expect(electronMocks.getFileHeadContent).toHaveBeenCalledWith(
        "/notes",
        "partially-staged.md",
        "INDEX",
      );
      expect(diffStoreMock.openDiff).toHaveBeenCalledWith(
        "partially-staged.md",
        "head content",
        "index content",
        { source: "staged", oldTitle: "HEAD", newTitle: "暂存区" },
      );
    });
  });

  it("refreshes file status after another dialog discards changes", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    electronMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: [],
        deleted: [],
        renamed: [],
        staged: [],
        conflicted: [],
      },
    });

    notifyGitStatusChange("/notes");

    await waitFor(() => {
      expect(electronMocks.getGitStatus).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("changed.md")).not.toBeInTheDocument();
    });
    expect(electronMocks.detectGitRepo).toHaveBeenCalledOnce();
    expect(electronMocks.getBranches).toHaveBeenCalledOnce();
  });

  it("adds tips to icon-only controls and hides the single-line commit scrollbar", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<GitPanel isOpen onClose={onClose} />);

    await screen.findByText("changed.md");

    const branchControl = screen.getByTitle("管理分支");
    expect(branchControl.parentElement?.parentElement).toHaveClass(
      "absolute",
      "right-5",
      "top-4",
    );
    expect(screen.queryByText("可选，留空将自动生成")).not.toBeInTheDocument();
    fireEvent.click(branchControl);
    expect(screen.getByLabelText("创建新分支")).toBeInTheDocument();
    const branchMenu = screen.getByLabelText("分支列表");
    expect(branchMenu).toHaveAttribute("data-branch-menu", "true");
    expect(branchMenu).toHaveStyle({
      backgroundColor: "var(--dropdown-background)",
      border: "1px solid var(--dropdown-border)",
      boxShadow: "var(--dropdown-shadow)",
    });
    expect(branchMenu.querySelector(".git-branch-menu__create")).toHaveClass(
      "border-t",
      "pt-1",
    );
    const selectedBranchButton = screen.getByRole("button", {
      name: /^main$/,
    });
    expect(selectedBranchButton).toHaveClass("rounded-md", "py-1");
    expect(selectedBranchButton.closest(".git-branch-row")).toHaveClass(
      "min-h-8",
    );
    expect(screen.getByTitle("切换为树形视图")).toBeInTheDocument();
    expect(screen.getByLabelText("全部暂存")).toBeInTheDocument();
    expect(screen.getByLabelText("全部暂存").parentElement).toHaveClass(
      "git-panel-tooltip--align-end",
    );
    expect(
      screen
        .getByRole("button", { name: "收起更改" })
        .closest(".overflow-x-hidden"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("changed.md").closest('[role="button"]'),
    ).toHaveClass("pr-4");
    expect(screen.getAllByLabelText("查看差异").length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("打开文件").length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("放弃更改").length).toBeGreaterThan(0);
    await user.hover(screen.getByTitle("切换为树形视图"));
    await expectTooltipContent("切换为树形视图");
    await user.unhover(screen.getByTitle("切换为树形视图"));

    await user.hover(screen.getByText("changed.md"));
    await user.hover(screen.getAllByLabelText("查看差异")[0]);
    await expectTooltipContent("查看差异");

    expect(
      screen.getByPlaceholderText("提交信息（留空将自动生成）..."),
    ).toHaveClass("overflow-hidden");
  });

  it("adds section actions for discarding and unstaging all changes", async () => {
    electronMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: ["new.md"],
        modified: ["changed.md"],
        deleted: [],
        renamed: [],
        staged: ["changed.md"],
        conflicted: [],
      },
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");

    expect(screen.getByLabelText("取消暂存所有更改")).toBeInTheDocument();
    expect(screen.getByLabelText("放弃所有更改")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("放弃所有更改"));
    expect(await screen.findByText("确认放弃更改")).toBeInTheDocument();
    expect(
      screen.getByText(
        "确定要放弃所有未暂存的更改吗？其中 1 个未跟踪文件将被删除。",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(electronMocks.discardWorkingTreeFiles).toHaveBeenCalledWith(
        "/notes",
        ["new.md"],
      );
    });
    expect(electronMocks.unstageFiles).not.toHaveBeenCalled();
    expect(electronMocks.discardWorkingTreeFiles).not.toHaveBeenCalledWith(
      "/notes",
      ["changed.md"],
    );
  });

  it("does not allow a filename to select all unstaged files", async () => {
    const name = "__ALL_GIT_CHANGES__";
    const initial = await electronMocks.getGitStatus();
    electronMocks.getGitStatus.mockResolvedValueOnce({
      ...initial,
      data: { ...initial.data, modified: [name, "other.md"] },
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    const row = (await screen.findByText(name)).closest<HTMLElement>(
      '[role="button"]',
    )!;
    fireEvent.click(within(row).getByLabelText("放弃更改"));
    fireEvent.click(await screen.findByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(electronMocks.discardWorkingTreeFiles).toHaveBeenCalledWith(
        "/notes",
        [name],
      ),
    );
  });

  it("cancels bulk discard if the file list changes while the dialog is open", async () => {
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    fireEvent.click(screen.getByLabelText("放弃所有更改"));
    await screen.findByText("确认放弃更改");
    const initial = await electronMocks.getGitStatus.mock.results[0].value;
    electronMocks.getGitStatus.mockResolvedValueOnce({
      ...initial,
      data: { ...initial.data, not_added: ["late.md"] },
    });
    notifyGitStatusChange("/notes");
    await screen.findByText("late.md");
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await screen.findByText(/文件状态已变化/);
    expect(electronMocks.discardWorkingTreeFiles).not.toHaveBeenCalled();
  });

  it("reports partial failures and refreshes status once for a batch discard", async () => {
    electronMocks.discardWorkingTreeFiles.mockResolvedValue({
      code: CodeResult.Fail,
      message: "已放弃 2/3 个文件的更改，1 个失败",
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    fireEvent.click(screen.getByLabelText("放弃所有更改"));
    fireEvent.click(await screen.findByRole("button", { name: "确定" }));
    await screen.findByText("已放弃 2/3 个文件的更改，1 个失败");
    expect(
      electronMocks.discardWorkingTreeFiles,
    ).toHaveBeenCalledExactlyOnceWith("/notes", [
      "changed.md",
      "new.md",
      "removed.md",
    ]);
    expect(electronMocks.getGitStatus).toHaveBeenCalledTimes(2);
    expect(electronMocks.getBranches).toHaveBeenCalledOnce();
    expect(electronMocks.openFile).not.toHaveBeenCalled();
  });

  it("shows a partially staged file in both change sections", async () => {
    electronMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [
          {
            path: "partially-staged.md",
            index: "M",
            working_dir: "M",
          },
        ],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: ["partially-staged.md"],
        deleted: [],
        renamed: [],
        staged: ["partially-staged.md"],
        conflicted: [],
      },
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    expect(await screen.findAllByText("partially-staged.md")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "收起已暂存的更改" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "收起更改" }),
    ).toBeInTheDocument();
    const stagedSection = screen
      .getByRole("button", { name: "收起已暂存的更改" })
      .closest("section");
    const unstagedSection = screen
      .getByRole("button", { name: "收起更改" })
      .closest("section");
    expect(
      within(stagedSection as HTMLElement).getByRole("checkbox"),
    ).toBeChecked();
    expect(
      within(unstagedSection as HTMLElement).getByRole("checkbox"),
    ).not.toBeChecked();
  });

  it("discards only working tree changes from a partially staged file", async () => {
    electronMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [
          {
            path: "partially-staged.md",
            index: "M",
            working_dir: "M",
          },
        ],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: ["partially-staged.md"],
        deleted: [],
        renamed: [],
        staged: ["partially-staged.md"],
        conflicted: [],
      },
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    expect(await screen.findAllByText("partially-staged.md")).toHaveLength(2);
    expect(screen.getAllByLabelText("放弃更改")).toHaveLength(1);

    fireEvent.click(screen.getByLabelText("放弃更改"));
    fireEvent.click(await screen.findByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(electronMocks.discardWorkingTreeFiles).toHaveBeenCalledWith(
        "/notes",
        ["partially-staged.md"],
      );
    });
    expect(electronMocks.unstageFiles).not.toHaveBeenCalled();
  });

  it("commits only the current index when unstaged changes are excluded", async () => {
    electronMocks.getGitStatus.mockResolvedValue({
      code: CodeResult.Success,
      data: {
        current: "main",
        tracking: "origin/main",
        files: [
          {
            path: "partially-staged.md",
            index: "M",
            working_dir: "M",
          },
        ],
        ahead: 0,
        behind: 0,
        created: [],
        not_added: [],
        modified: ["partially-staged.md"],
        deleted: [],
        renamed: [],
        staged: ["partially-staged.md"],
        conflicted: [],
      },
    });
    electronMocks.commitChanges.mockResolvedValue({
      code: CodeResult.Success,
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findAllByText("partially-staged.md");
    fireEvent.click(screen.getByLabelText("包含未暂存的更改"));
    fireEvent.click(screen.getByRole("button", { name: "提交" }));

    await waitFor(() => {
      expect(electronMocks.commitChanges).toHaveBeenCalledWith(
        "/notes",
        expect.objectContaining({
          files: [],
          push: false,
        }),
      );
    });
    expect(electronMocks.flushGitWorkingTree).not.toHaveBeenCalled();
  });

  it("stages only the visible changes when committing with unstaged changes included", async () => {
    electronMocks.commitChanges.mockResolvedValue({
      code: CodeResult.Success,
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    fireEvent.click(screen.getByRole("button", { name: "提交" }));

    await waitFor(() => {
      expect(electronMocks.commitChanges).toHaveBeenCalledWith(
        "/notes",
        expect.objectContaining({
          files: ["changed.md", "new.md", "removed.md"],
          push: false,
        }),
      );
    });
  });

  it("refreshes both change sections after staging remaining file changes", async () => {
    electronMocks.getGitStatus
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "origin/main",
          files: [
            {
              path: "partially-staged.md",
              index: "M",
              working_dir: "M",
            },
          ],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: [],
          modified: ["partially-staged.md"],
          deleted: [],
          renamed: [],
          staged: ["partially-staged.md"],
          conflicted: [],
        },
      })
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: {
          current: "main",
          tracking: "origin/main",
          files: [
            {
              path: "partially-staged.md",
              index: "M",
              working_dir: " ",
            },
          ],
          ahead: 0,
          behind: 0,
          created: [],
          not_added: [],
          modified: [],
          deleted: [],
          renamed: [],
          staged: ["partially-staged.md"],
          conflicted: [],
        },
      });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    expect(await screen.findAllByText("partially-staged.md")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "全部暂存" }));

    await waitFor(() => {
      expect(electronMocks.addFilesToStaging).toHaveBeenCalledWith("/notes", [
        "partially-staged.md",
      ]);
      expect(screen.getAllByText("partially-staged.md")).toHaveLength(1);
    });
    expect(
      screen.queryByRole("button", { name: "收起更改" }),
    ).not.toBeInTheDocument();
  });

  it("retries history only on request and refreshes it after pulling", async () => {
    electronMocks.getCommitHistory
      .mockResolvedValueOnce({ code: CodeResult.Fail, message: "历史暂不可用" })
      .mockResolvedValueOnce({ code: CodeResult.Success, data: [] });
    electronMocks.pullFromRemote.mockResolvedValueOnce({
      code: CodeResult.Success,
    });
    render(<GitPanel isOpen onClose={vi.fn()} />);
    await screen.findByText("changed.md");
    const historyButton = screen.getByRole("button", { name: "查看 Git 历史" });
    fireEvent.click(historyButton);
    expect(await screen.findByRole("alert")).toHaveTextContent("历史暂不可用");
    expect(electronMocks.getCommitHistory).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "重试加载历史" }));
    await screen.findByText("暂无提交记录");
    expect(electronMocks.getCommitHistory).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "查看文件状态" }));
    fireEvent.click(screen.getByRole("button", { name: "拉取" }));
    await screen.findByText("拉取成功");
    fireEvent.click(historyButton);
    await screen.findByText("feat: add git history");
    expect(electronMocks.getCommitHistory).toHaveBeenCalledTimes(3);
  });

  it("switches between file status and git history with compact icon controls", async () => {
    electronMocks.getCommitHistory
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: Array.from({ length: 5 }, (_, index) => ({
          hash: `${index + 1}`.repeat(40).slice(0, 40),
          shortHash: `${index + 1}`.repeat(7).slice(0, 7),
          subject:
            index === 0 ? "feat: add git history" : `docs: history ${index}`,
          authorName: "qiuweikang",
          authorEmail: "qiuweikang@example.com",
          date: "2026-07-01T10:00:00+08:00",
        })),
      })
      .mockResolvedValueOnce({
        code: CodeResult.Success,
        data: [
          {
            hash: "6666666666666666666666666666666666666666",
            shortHash: "6666666",
            subject: "fix: load more history",
            authorName: "qiuweikang",
            authorEmail: "qiuweikang@example.com",
            date: "2026-07-01T11:00:00+08:00",
          },
        ],
      });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    expect(screen.getByText("Git 操作").closest(".shadow-2xl")).toHaveClass(
      "h-[min(82vh,calc(100vh-32px))]",
    );
    expect(screen.queryByRole("tab", { name: "历史" })).not.toBeInTheDocument();
    const changesButton = screen.getByRole("button", { name: "查看文件状态" });
    const historyButton = screen.getByRole("button", { name: "查看 Git 历史" });
    expect(changesButton).toHaveAttribute("data-selected", "true");
    expect(historyButton).not.toHaveAttribute("data-selected");
    expect(changesButton).toHaveAttribute("aria-pressed", "true");
    expect(historyButton).toHaveAttribute("aria-pressed", "false");
    expect(changesButton).toHaveClass("h-7", "w-7", "rounded-md");
    expect(changesButton.parentElement?.parentElement).toHaveClass(
      "rounded-lg",
      "border",
      "p-0.5",
    );
    fireEvent.click(historyButton);

    expect(
      await screen.findByText("feat: add git history"),
    ).toBeInTheDocument();
    expect(historyButton).toHaveAttribute("data-selected", "true");
    expect(changesButton).not.toHaveAttribute("data-selected");
    expect(historyButton).toHaveAttribute("aria-pressed", "true");
    expect(changesButton).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("1111111")).toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText("提交信息（留空将自动生成）..."),
    ).not.toBeInTheDocument();
    expect(electronMocks.getCommitHistory).toHaveBeenCalledWith("/notes", 0, 5);
    expect(electronMocks.getCommitDetail).not.toHaveBeenCalled();
    expect(
      screen.queryByText(
        "src/renderer/src/features/git/components/git-panel.tsx",
      ),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("feat: add git history"));

    expect(
      await screen.findByText(
        "src/renderer/src/features/git/components/git-panel.tsx",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("+12")).toBeInTheDocument();
    expect(screen.getByText("-3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "查看差异" }));

    expect(diffStoreMock.openDiff).toHaveBeenCalledWith(
      "src/renderer/src/features/git/components/git-panel.tsx",
      "",
      "",
      { source: "history", oldTitle: "父提交", newTitle: "当前提交" },
    );
    expect(electronMocks.getCommitFileContent).toHaveBeenCalledWith(
      "/notes",
      "1111111111111111111111111111111111111111",
      "src/renderer/src/features/git/components/git-panel.tsx",
      "M",
      undefined,
    );
    await waitFor(() => {
      expect(diffStoreMock.updateContent).toHaveBeenCalledWith(
        "old content",
        "new content",
      );
    });

    fireEvent.click(screen.getByTitle("加载更多历史"));

    await screen.findByText("fix: load more history");
    expect(electronMocks.getCommitHistory).toHaveBeenCalledWith("/notes", 5, 5);

    fireEvent.click(screen.getByRole("button", { name: "查看文件状态" }));
    expect(await screen.findByText("changed.md")).toBeInTheDocument();
  });

  it("provides diff and open controls for commit files, except deleted files", async () => {
    electronMocks.getCommitDetail.mockResolvedValueOnce({
      code: CodeResult.Success,
      data: {
        hash: "1111111111111111111111111111111111111111",
        shortHash: "1111111",
        parents: ["0000000000000000000000000000000000000000"],
        authorName: "qiuweikang",
        authorEmail: "qiuweikang@example.com",
        committerName: "qiuweikang",
        committerEmail: "qiuweikang@example.com",
        date: "2026-07-01T10:00:00+08:00",
        subject: "feat: add git history",
        body: "feat: add git history",
        files: [
          {
            path: "changed.md",
            status: "M",
            additions: 2,
            deletions: 1,
          },
          {
            path: "removed.md",
            status: "D",
            additions: 0,
            deletions: 4,
          },
        ],
      },
    });

    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    fireEvent.click(screen.getByRole("button", { name: "查看 Git 历史" }));
    fireEvent.click(await screen.findByText("feat: add git history"));

    const historyHeader = document.querySelector<HTMLElement>(
      "[data-git-history-header='true']",
    );
    expect(historyHeader).toHaveClass("sticky", "top-0", "z-10");
    expect(historyHeader?.style.backgroundColor).toBe(
      "color-mix(in srgb, var(--bg-secondary) 54%, var(--bg-primary))",
    );

    const diffButtons = await screen.findAllByRole("button", {
      name: "查看差异",
    });
    const detail = document.querySelector<HTMLElement>(
      "[data-git-history-detail='true']",
    );
    expect(detail).toHaveClass("border-t");
    expect(detail).not.toHaveClass("rounded-lg");
    expect(diffButtons).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "打开 changed.md" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "打开 removed.md" }),
    ).not.toBeInTheDocument();

    fireEvent.click(diffButtons[0]);
    expect(electronMocks.getCommitFileContent).toHaveBeenCalledWith(
      "/notes",
      "1111111111111111111111111111111111111111",
      "changed.md",
      "M",
      undefined,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开 changed.md" }));
    await waitFor(() => {
      expect(electronMocks.openFile).toHaveBeenCalledWith("/notes/changed.md");
    });
  });

  it("resets transient state whenever the Git panel opens", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(<GitPanel isOpen onClose={onClose} />);

    await screen.findByText("changed.md");
    await user.type(
      screen.getByPlaceholderText("提交信息（留空将自动生成）..."),
      "draft message",
    );
    fireEvent.click(screen.getByRole("button", { name: "查看 Git 历史" }));
    expect(
      await screen.findByText("feat: add git history"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("feat: add git history"));
    expect(
      await screen.findByText(
        "src/renderer/src/features/git/components/git-panel.tsx",
      ),
    ).toBeInTheDocument();

    rerender(<GitPanel isOpen={false} onClose={onClose} />);
    rerender(<GitPanel isOpen onClose={onClose} />);

    await screen.findByText("changed.md");
    expect(screen.getByText("文件状态")).toBeInTheDocument();
    expect(screen.queryByText("feat: add git history")).not.toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("提交信息（留空将自动生成）..."),
    ).toHaveValue("");
    expect(diffStoreMock.closeDiff).toHaveBeenCalled();
  });

  it("retains the draft across tabs without re-rendering file rows on each character", async () => {
    const onRender = vi.fn();
    electronMocks.commitChanges.mockResolvedValueOnce({
      code: CodeResult.Success,
    });
    render(
      <Profiler id="panel" onRender={onRender}>
        <GitPanel isOpen onClose={vi.fn()} />
      </Profiler>,
    );
    await screen.findByText("changed.md");
    const input = screen.getByLabelText("提交信息");
    onRender.mockClear();
    fireEvent.change(input, { target: { value: "文" } });
    fireEvent.change(input, { target: { value: "文档修正" } });
    expect(onRender).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看 Git 历史" }));
    await screen.findByText("feat: add git history");
    fireEvent.click(screen.getByRole("button", { name: "查看文件状态" }));
    expect(screen.getByLabelText("提交信息")).toHaveValue("文档修正");
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await screen.findByText("提交成功");
    expect(electronMocks.commitChanges).toHaveBeenCalledWith(
      "/notes",
      expect.objectContaining({ message: "文档修正" }),
    );
    expect(screen.getByLabelText("提交信息")).toHaveValue("");
  });

  it("keeps panel state when the workspace tree refreshes without changing root path", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");
    await user.type(
      screen.getByPlaceholderText("提交信息（留空将自动生成）..."),
      "draft message",
    );

    treeStoreMock.treeRoot = { key: "/notes", title: "notes refreshed" };
    rerender(<GitPanel isOpen onClose={vi.fn()} />);

    expect(
      screen.getByPlaceholderText("提交信息（留空将自动生成）..."),
    ).toHaveValue("draft message");
    expect(screen.getByText("changed.md")).toBeInTheDocument();
  });

  it("hides the view switch tip after toggling between file status and git history", async () => {
    const user = userEvent.setup();
    render(<GitPanel isOpen onClose={vi.fn()} />);

    await screen.findByText("changed.md");

    const historyButton = screen.getByRole("button", { name: "查看 Git 历史" });
    expect(historyButton).not.toHaveAttribute("title");
    await user.hover(historyButton);
    await expectTooltipContent("查看 Git 历史");
    expect(historyButton.closest(".git-panel-tooltip")).toHaveClass(
      "git-panel-tooltip--visible",
    );
    await user.click(historyButton);

    expect(historyButton.closest(".git-panel-tooltip")).toHaveClass(
      "git-panel-tooltip--hidden",
    );
    expect(
      await screen.findByText("feat: add git history"),
    ).toBeInTheDocument();

    const fileStatusButton = screen.getByRole("button", {
      name: "查看文件状态",
    });
    expect(fileStatusButton).not.toHaveAttribute("title");
    await user.hover(fileStatusButton);
    await user.click(fileStatusButton);

    expect(fileStatusButton.closest(".git-panel-tooltip")).toHaveClass(
      "git-panel-tooltip--hidden",
    );
    expect(await screen.findByText("changed.md")).toBeInTheDocument();
  });
});
