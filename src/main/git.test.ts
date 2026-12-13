import { promises as fs } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeResult } from "../shared/types";
import { MAX_IMAGE_BYTES } from "../shared/image-file";
import {
  addFiles,
  unstageFiles,
  commit,
  deleteBranch,
  discardChanges,
  discardWorkingTreeFiles,
  getFileHeadContent,
  push,
  renameBranch,
  upload,
} from "./git";

const gitMocks = vi.hoisted(() => ({
  add: vi.fn(),
  branchLocal: vi.fn(),
  checkout: vi.fn(),
  commit: vi.fn(),
  deleteLocalBranch: vi.fn(),
  env: vi.fn(),
  raw: vi.fn(),
  revparse: vi.fn(),
  reset: vi.fn(),
  showBuffer: vi.fn(),
  simpleGit: vi.fn(),
  status: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

vi.mock("simple-git", () => ({
  simpleGit: gitMocks.simpleGit,
}));

describe("legacy Git upload failures", () => {
  const config = { localPath: "/notes", repoUrl: "", email: "", username: "" };
  const pull = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    gitMocks.simpleGit.mockReturnValue({
      env: gitMocks.env,
      checkIsRepo: vi.fn().mockResolvedValue(true),
      status: vi.fn().mockResolvedValue({ files: [{ path: "note.md" }] }),
      pull,
      addConfig: vi.fn(),
      add: gitMocks.add,
      commit: gitMocks.commit,
      raw: gitMocks.raw,
    });
  });

  it.each([
    ["上传", gitMocks.simpleGit],
    ["拉取", pull],
    ["暂存", gitMocks.add],
  ] as const)(
    "does not imply a push started after a timeout during %s",
    async (phase, operation) => {
      operation.mockImplementationOnce(() => {
        throw new Error("block timeout reached");
      });
      const result = await upload(config);
      expect(result).toMatchObject({
        code: CodeResult.Fail,
        errorKind: "timeout",
        message: expect.stringContaining(phase + "失败"),
      });
      expect(result.resultUnknown).toBeUndefined();
      expect(result.committed).toBeUndefined();
      expect(gitMocks.commit).not.toHaveBeenCalled();
      expect(gitMocks.raw).not.toHaveBeenCalled();
    },
  );

  it("reports the local commit and unknown remote result after a push timeout", async () => {
    gitMocks.raw.mockRejectedValueOnce(new Error("block timeout reached"));
    const result = await upload(config);
    expect(result).toMatchObject({
      code: CodeResult.Fail,
      errorKind: "timeout",
      committed: true,
      resultUnknown: true,
      message: expect.stringContaining("推送结果尚未确认"),
    });
    expect(gitMocks.commit).toHaveBeenCalledOnce();
    expect(gitMocks.raw).toHaveBeenCalledWith(["push", "origin", "HEAD"]);
  });
});

describe("git branch operations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    gitMocks.simpleGit.mockReturnValue({
      branchLocal: gitMocks.branchLocal,
      deleteLocalBranch: gitMocks.deleteLocalBranch,
      env: gitMocks.env,
      raw: gitMocks.raw,
    });
  });

  it("renames a local branch", async () => {
    const result = await renameBranch("/notes", "feature/old", "feature/new");

    expect(gitMocks.raw).toHaveBeenCalledWith([
      "branch",
      "-m",
      "feature/old",
      "feature/new",
    ]);
    expect(result).toEqual({
      code: CodeResult.Success,
      message: "已将分支 feature/old 重命名为 feature/new",
    });
  });

  it("refuses to delete the current branch", async () => {
    gitMocks.branchLocal.mockResolvedValue({ current: "develop" });

    const result = await deleteBranch("/notes", "develop");

    expect(gitMocks.deleteLocalBranch).not.toHaveBeenCalled();
    expect(result).toEqual({
      code: CodeResult.Fail,
      message: "不能删除当前分支，请先切换到其他分支",
    });
  });

  it("uses Git safe deletion for a non-current branch", async () => {
    gitMocks.branchLocal.mockResolvedValue({ current: "develop" });

    const result = await deleteBranch("/notes", "feature/merged");

    expect(gitMocks.deleteLocalBranch).toHaveBeenCalledWith("feature/merged");
    expect(result).toEqual({
      code: CodeResult.Success,
      message: "已删除分支: feature/merged",
    });
  });
});

describe("git file content", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    gitMocks.simpleGit.mockReturnValue({
      add: gitMocks.add,
      checkout: gitMocks.checkout,
      commit: gitMocks.commit,
      env: gitMocks.env,
      raw: gitMocks.raw,
      showBuffer: gitMocks.showBuffer,
      status: gitMocks.status,
    });
  });

  it("reads the staged file content from the Git index", async () => {
    gitMocks.raw.mockResolvedValue("index content");

    const result = await getFileHeadContent(
      "D:/notes",
      "docs\\changed.md",
      "INDEX",
    );

    expect(gitMocks.raw).toHaveBeenCalledWith(["show", ":docs/changed.md"]);
    expect(result).toEqual({
      code: CodeResult.Success,
      data: "index content",
    });
  });

  it("returns SVG and ICO versions as correctly typed data URLs", async () => {
    const bytes = Buffer.from([0, 255, 128, 10]);
    gitMocks.raw.mockResolvedValue("4");
    gitMocks.showBuffer.mockResolvedValue(bytes);
    expect(
      (await getFileHeadContent("/notes", "attachments/logo.SVG")).data,
    ).toBe(`data:image/svg+xml;base64,${bytes.toString("base64")}`);
    expect(
      (await getFileHeadContent("/notes", "attachments/icon.ico", "INDEX"))
        .data,
    ).toBe(`data:image/x-icon;base64,${bytes.toString("base64")}`);
    expect(gitMocks.showBuffer).toHaveBeenCalledWith([":attachments/icon.ico"]);
  });

  it("reports oversized images as preview errors instead of missing versions", async () => {
    gitMocks.raw.mockResolvedValue(String(MAX_IMAGE_BYTES + 1));
    const result = await getFileHeadContent("/notes", "attachments/photo.png");
    expect(result).toMatchObject({
      code: CodeResult.Fail,
      imagePreviewError: true,
    });
    expect(gitMocks.showBuffer).not.toHaveBeenCalled();
  });
});

describe("git working tree operations", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    gitMocks.simpleGit.mockReturnValue({
      add: gitMocks.add,
      checkout: gitMocks.checkout,
      commit: gitMocks.commit,
      env: gitMocks.env,
      raw: gitMocks.raw,
      revparse: gitMocks.revparse.mockResolvedValue(""),
      reset: gitMocks.reset,
      status: gitMocks.status,
    });
  });

  it("blocks staging, unstaging and auto-staging from repository subdirectories", async () => {
    gitMocks.revparse.mockResolvedValue("nested/");
    const dir = "/notes/nested";
    const files = ["same.md"];
    for (const result of [
      await addFiles(dir, files),
      await unstageFiles(dir, files),
      await commit(dir, { message: "test", files }),
    ]) {
      expect(result).toMatchObject({
        code: CodeResult.Fail,
        message: expect.stringContaining("仓库根目录"),
      });
    }
    expect(gitMocks.add).not.toHaveBeenCalled();
    expect(gitMocks.reset).not.toHaveBeenCalled();
    expect(gitMocks.commit).not.toHaveBeenCalled();
  });

  it("passes explicit file paths literally to both Git index operations", async () => {
    const files = ["x*.md", "--all", ":(exclude)y"];
    const literal = files.map((file) => ":(literal)" + file);
    await addFiles("/notes", files);
    await unstageFiles("/notes", files);
    await commit("/notes", { message: "test", files });
    expect(gitMocks.add.mock.calls).toEqual([
      [["--", ...literal]],
      [["--", ...literal]],
    ]);
    expect(gitMocks.reset).toHaveBeenCalledExactlyOnceWith([
      "HEAD",
      "--",
      ...literal,
    ]);
  });

  it("rejects a nested workspace before reading relative status paths", async () => {
    gitMocks.revparse.mockResolvedValue("subfolder/");
    const result = await discardWorkingTreeFiles("/notes/subfolder", ["a.md"]);
    expect(result).toMatchObject({
      code: CodeResult.Fail,
      message: expect.stringContaining("仓库根目录"),
    });
    expect(gitMocks.status).not.toHaveBeenCalled();
    expect(gitMocks.checkout).not.toHaveBeenCalled();
  });

  it("rejects stale directory names, patterns, and staged-only paths", async () => {
    gitMocks.status.mockResolvedValue({
      files: [
        { path: "docs/a.md", index: " ", working_dir: "M" },
        { path: "staged.md", index: "M", working_dir: " " },
      ],
    });
    const files = ["docs", "docs/*.md", "staged.md"];
    const result = await discardWorkingTreeFiles("/notes", files);
    expect(result).toMatchObject({
      code: CodeResult.Fail,
      data: { failed: files, unchanged: files },
    });
    expect(gitMocks.checkout).not.toHaveBeenCalled();
  });

  it("deletes only explicitly untracked files and reports unlink failures", async () => {
    const unlink = vi
      .spyOn(fs, "unlink")
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error("locked"));
    try {
      gitMocks.status.mockResolvedValue({
        files: ["draft.md", "busy.md"].map((file) => ({
          path: file,
          index: "?",
          working_dir: "?",
        })),
      });
      const result = await discardWorkingTreeFiles("/notes", [
        "draft.md",
        "busy.md",
        "missing.md",
      ]);
      expect(unlink.mock.calls).toEqual([
        [join("/notes", "draft.md")],
        [join("/notes", "busy.md")],
      ]);
      expect(result).toMatchObject({
        code: CodeResult.Fail,
        data: { deleted: ["draft.md"], failed: ["busy.md", "missing.md"] },
      });
      expect(gitMocks.checkout).not.toHaveBeenCalled();
    } finally {
      unlink.mockRestore();
    }
  });

  it("uses one status scan and one checkout for a batch of tracked files", async () => {
    gitMocks.status.mockResolvedValue({
      files: ["a.md", "b.md", "*.md"].map((path) => ({
        path,
        working_dir: "M",
      })),
    });
    const result = await discardWorkingTreeFiles("/notes", [
      "a.md",
      "b.md",
      "a.md",
      "*.md",
    ]);
    expect(result.code).toBe(CodeResult.Success);
    expect(gitMocks.status).toHaveBeenCalledOnce();
    expect(gitMocks.checkout).toHaveBeenCalledExactlyOnceWith([
      "--",
      ":(literal)a.md",
      ":(literal)b.md",
      ":(literal)*.md",
    ]);
  });

  it("keeps per-file failures and never unstages partially staged paths", async () => {
    gitMocks.status.mockResolvedValue({
      files: ["a.md", "blocked.md"].map((path) => ({ path, working_dir: "M" })),
      staged: ["a.md"],
    });
    gitMocks.checkout.mockImplementation(async (args: string[]) => {
      if (args.includes(":(literal)blocked.md"))
        throw new Error(
          "pathspec blocked.md did not match any file(s) known to git",
        );
    });
    const result = await discardWorkingTreeFiles("/notes", [
      "a.md",
      "blocked.md",
    ]);
    expect(gitMocks.status).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      code: CodeResult.Fail,
      data: { restored: ["a.md"], failed: ["blocked.md"], deleted: [] },
    });
  });

  it("stops immediately on index lock failures across multiple batches", async () => {
    const files = Array.from({ length: 210 }, (_, i) => i + ".md");
    gitMocks.status.mockResolvedValue({
      files: files.map((path) => ({ path, working_dir: "M" })),
    });
    gitMocks.checkout.mockRejectedValue(
      new Error("unable to create index.lock"),
    );
    const result = await discardWorkingTreeFiles("/notes", files);
    expect(gitMocks.checkout).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      code: CodeResult.Fail,
      message: expect.stringContaining("占用"),
      data: { failed: files },
    });
  });

  it("discards only the working tree changes of a partially staged file", async () => {
    gitMocks.status.mockResolvedValue({
      created: [],
      not_added: [],
      files: [{ path: "partially-staged.md", index: "M", working_dir: "M" }],
      staged: ["partially-staged.md"],
    });

    const result = await discardChanges("/notes", "partially-staged.md");

    expect(gitMocks.checkout).toHaveBeenCalledWith([
      "--",
      ":(literal)partially-staged.md",
    ]);
    expect(result).toEqual({
      code: CodeResult.Success,
      message: "已放弃工作区更改",
    });
  });

  it("commits the current index without staging remaining changes", async () => {
    const result = await commit("/notes", {
      message: "test: keep staged boundary",
      files: [],
    });

    expect(gitMocks.add).not.toHaveBeenCalled();
    expect(gitMocks.commit).toHaveBeenCalledWith("test: keep staged boundary");
    expect(result.code).toBe(CodeResult.Success);
  });

  it("stages all working tree changes when commit files are omitted", async () => {
    const result = await commit("/notes", {
      message: "test: include working tree",
    });

    expect(gitMocks.add).toHaveBeenCalledWith(".");
    expect(gitMocks.commit).toHaveBeenCalledWith("test: include working tree");
    expect(result.code).toBe(CodeResult.Success);
  });

  it("pushes the current HEAD without resolving the local branch", async () => {
    const result = await commit("/notes", {
      message: "test: push current head",
      files: [],
      push: true,
    });

    expect(gitMocks.branchLocal).not.toHaveBeenCalled();
    expect(gitMocks.raw).toHaveBeenCalledWith(["push", "origin", "HEAD"]);
    expect(gitMocks.simpleGit).toHaveBeenCalledTimes(2);
    expect(gitMocks.simpleGit.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        config: expect.arrayContaining([
          "http.lowSpeedLimit=1",
          "http.lowSpeedTime=30",
        ]),
        timeout: { block: 120_000 },
      }),
    );
    const environment = gitMocks.env.mock.calls[0]?.[0] as
      | NodeJS.ProcessEnv
      | undefined;
    expect(environment?.GIT_TERMINAL_PROMPT).toBe("0");
    expect(result.code).toBe(CodeResult.Success);
  });

  it("uses the current HEAD for standalone pushes", async () => {
    const result = await push("/notes");

    expect(gitMocks.branchLocal).not.toHaveBeenCalled();
    expect(gitMocks.raw).toHaveBeenCalledWith(["push", "origin", "HEAD"]);
    expect(result.code).toBe(CodeResult.Success);
  });

  it("records only bounded push stage timings and never hook output", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      gitMocks.raw.mockImplementationOnce(async () => {
        const { progress } = gitMocks.simpleGit.mock.calls[0][0];
        progress({ stage: "untrusted-text", progress: 10 });
        progress({ stage: "counting", progress: 100 });
        progress({ stage: "writing", progress: 100 });
      });
      expect((await push("/notes")).code).toBe(CodeResult.Success);
      expect(log).toHaveBeenCalledWith(
        "[Git operation]",
        expect.objectContaining({
          phase: "push",
          success: true,
          durationMs: expect.any(Number),
          firstProgressMs: expect.any(Number),
          countingDoneMs: expect.any(Number),
          writingDoneMs: expect.any(Number),
          afterWritingMs: expect.any(Number),
        }),
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain("untrusted-text");
    } finally {
      log.mockRestore();
    }
  });

  it("preserves the inherited environment needed by proxies and SSH authentication", async () => {
    vi.stubEnv("HTTPS_PROXY", "http://proxy.invalid:8080");
    vi.stubEnv("SSH_AUTH_SOCK", "/tmp/keep-notes-test-agent.sock");
    vi.stubEnv("PATH", "/keep-notes-test/bin");
    vi.stubEnv("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    vi.stubEnv("GIT_ASKPASS", "/keep-notes-test/askpass");
    vi.stubEnv("PAGER", "");

    await push("/notes");

    const environment = gitMocks.env.mock.calls[0]?.[0] as
      | NodeJS.ProcessEnv
      | undefined;
    // 逐项断言测试注入的值，失败时也不把整个进程环境输出到测试日志。
    expect(environment?.HTTPS_PROXY).toBe("http://proxy.invalid:8080");
    expect(environment?.SSH_AUTH_SOCK).toBe("/tmp/keep-notes-test-agent.sock");
    expect(environment?.PATH).toBe("/keep-notes-test/bin");
    expect(environment?.GIT_SSH_COMMAND).toBe("ssh -o BatchMode=yes");
    expect(environment?.GIT_ASKPASS).toBe("/keep-notes-test/askpass");
    expect(environment?.GIT_TERMINAL_PROMPT).toBe("0");
    expect(gitMocks.simpleGit).toHaveBeenCalledWith(
      expect.objectContaining({
        unsafe: expect.objectContaining({
          allowUnsafeSshCommand: true,
          allowUnsafeAskPass: true,
          allowUnsafePager: true,
        }),
      }),
    );
  });

  it("reports that the local commit succeeded when the following push fails", async () => {
    gitMocks.raw.mockRejectedValueOnce(new Error("network unavailable"));

    const result = await commit("/notes", {
      message: "test: preserve local commit",
      files: [],
      push: true,
    });

    expect(gitMocks.commit).toHaveBeenCalledOnce();
    expect(result).toEqual({
      code: CodeResult.Fail,
      committed: true,
      errorKind: "network",
      message: expect.stringContaining("提交成功"),
    });
  });

  it("returns a retryable message when a remote operation times out", async () => {
    gitMocks.raw.mockRejectedValueOnce(
      new Error("GitPluginError: block timeout reached"),
    );

    const result = await push("/notes");

    expect(result).toEqual({
      code: CodeResult.Fail,
      errorKind: "timeout",
      resultUnknown: true,
      message: expect.stringContaining("请先核对远程"),
    });
  });

  it.each([
    ["Permission denied (publickey).", "ssh"],
    ["fatal: Authentication failed", "credentials"],
    ["fatal: Could not resolve proxy", "proxy"],
    ["[rejected] main -> main (fetch first)", "rejected"],
    ["fatal: 'origin' does not appear to be a git repository", "remote"],
    ["fatal: unable to create .git/index.lock: File exists", "locked"],
    ["[remote rejected] (pre-receive hook declined)", "hook"],
    ["fatal: the remote end hung up unexpectedly", "interrupted"],
    ["unknown transport failure", "other"],
  ])("classifies %s without exposing remote details", async (reason, kind) => {
    gitMocks.raw.mockRejectedValueOnce(
      new Error(reason + " https://private.invalid/notes.git"),
    );
    const result = await push("/notes");
    expect(result).toMatchObject({ code: CodeResult.Fail, errorKind: kind });
    expect(result.message).not.toContain("private.invalid");
    expect(result.message).not.toContain("GitHub");
  });
});

describe("push environment diagnostics", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    gitMocks.simpleGit.mockReturnValue({
      env: gitMocks.env,
      raw: gitMocks.raw,
    });
    // 隔离测试进程的环境，断言和日志都不依赖本机设置。
    for (const key of [
      "http_proxy",
      "https_proxy",
      "HTTPS_PROXY",
      "all_proxy",
      "ALL_PROXY",
      "GIT_PROXY_COMMAND",
      "SSH_AUTH_SOCK",
      "GIT_ASKPASS",
      "SSH_ASKPASS",
    ]) {
      vi.stubEnv(key, undefined);
    }
  });

  it.each([
    [2_999, true, "http_proxy", "GIT_ASKPASS", true],
    [3_000, true, "HTTPS_PROXY", "GIT_ASKPASS", true],
    [5, false, "all_proxy", "SSH_ASKPASS", false],
    [5, false, "GIT_PROXY_COMMAND", null, true],
    [5, false, null, null, false],
  ] as const)(
    "limits diagnostics for a %i ms push (success %s, proxy %s)",
    async (durationMs, success, proxy, askPass, hasSshAuthSock) => {
      if (proxy) vi.stubEnv(proxy, "synthetic-proxy");
      if (askPass) vi.stubEnv(askPass, "synthetic-helper");
      vi.stubEnv("SSH_AUTH_SOCK", hasSshAuthSock ? "synthetic-socket" : "");
      vi.stubEnv("NO_PROXY", "*");

      let now = 0;
      const timer = vi.spyOn(performance, "now").mockImplementation(() => now);
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      try {
        gitMocks.raw.mockImplementationOnce(async () => {
          // 推送进行期间主进程的变化不应影响已启动的 Git 子进程诊断。
          vi.stubEnv("SSH_AUTH_SOCK", undefined);
          now = durationMs;
          if (!success) throw new Error("synthetic-failure");
        });
        const result = await push("/notes");
        expect(result.code).toBe(
          success ? CodeResult.Success : CodeResult.Fail,
        );
        const flags =
          success && durationMs < 3_000
            ? {}
            : {
                hasProxyEnv: !!proxy,
                hasSshAuthSock,
                hasAskPassEnv: !!askPass,
              };
        expect(info.mock.calls).toEqual([
          ["[Git operation]", { phase: "push", success, durationMs, ...flags }],
        ]);
        expect(gitMocks.raw).toHaveBeenCalledOnce();
      } finally {
        timer.mockRestore();
        info.mockRestore();
      }
    },
  );
});
