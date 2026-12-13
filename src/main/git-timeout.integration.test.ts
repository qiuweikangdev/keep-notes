import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { SimpleGitOptions } from "simple-git";
import { expect, it, vi } from "vitest";
import { CodeResult } from "../shared/types";
import { push } from "./git";

const execute = promisify(execFile);
const blockMs = 1_000;

vi.mock("simple-git", async (importOriginal) => {
  const { simpleGit } = await importOriginal<typeof import("simple-git")>();
  return {
    // 只缩短等待时间，保留真实的进度解析、超时插件与 Git 子进程。
    simpleGit(options: Partial<SimpleGitOptions>) {
      return simpleGit({
        ...options,
        timeout: options.timeout && { ...options.timeout, block: blockMs },
      });
    },
  };
});

it.each(["silent", "progress"] as const)(
  "applies the push inactivity timeout to a %s pre-push hook",
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), "keep-notes-git-timeout-"));
    const work = join(root, "work");
    const remote = join(root, "remote.git");
    const git = (...args: string[]) => execute("git", args, { cwd: root });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      // 忽略宿主仓库和系统配置，限制所有 Git 子进程只能使用本地文件协议。
      for (const key of Object.keys(process.env)) {
        if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
      }
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("HOME", root);
      vi.stubEnv("XDG_CONFIG_HOME", root);
      vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
      await git("init", "--bare", remote);
      await git("init", "--initial-branch=main", work);
      await git("-C", work, "config", "user.name", "Git timeout test");
      await git("-C", work, "config", "user.email", "test@invalid.test");
      await git("-C", work, "commit", "--allow-empty", "-m", "test: init");
      await git("-C", work, "remote", "add", "origin", remote);

      // 两组耗时都超过单次超时窗口；只有第二组会持续向 stderr 报告进度。
      const output =
        mode === "progress"
          ? 'echo "Writing objects: $((i * 100 / 8))% ($i/8)" >&2'
          : ":";
      await writeFile(
        join(work, ".git/hooks/pre-push"),
        `#!/bin/sh
for i in 1 2 3 4 5 6 7 8; do
  ${output}
  sleep 0.2
done
`,
        { mode: 0o755 },
      );

      const started = performance.now();
      const result = await push(work);
      if (mode === "silent") {
        expect(result).toMatchObject({
          code: CodeResult.Fail,
          errorKind: "timeout",
          resultUnknown: true,
        });
      } else {
        expect(result.code).toBe(CodeResult.Success);
        expect(performance.now() - started).toBeGreaterThan(blockMs);
        expect(info).toHaveBeenCalledWith(
          "[Git operation]",
          expect.objectContaining({
            phase: "push",
            success: true,
            firstProgressMs: expect.any(Number),
            writingDoneMs: expect.any(Number),
          }),
        );
        const localHead = await git("-C", work, "rev-parse", "HEAD");
        const remoteHead = await git(
          "-C",
          remote,
          "rev-parse",
          "refs/heads/main",
        );
        expect(remoteHead.stdout).toBe(localHead.stdout);
      }
    } finally {
      info.mockRestore();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  10_000,
);
