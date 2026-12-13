import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  prepareAppReplacement,
  prepareMacUpdatePackage,
} from "./update-installer";

describe("prepareMacUpdatePackage", () => {
  it("extracts a downloaded macOS zip and repairs the app with a local ad-hoc signature", async () => {
    const appPath = "/tmp/keep-notes-update/Keep Notes.app";
    let verifyCount = 0;
    const runCommand = vi.fn(async (command: string, args: string[]) => {
      if (command === "codesign" && args[0] === "--verify") {
        verifyCount += 1;
        if (verifyCount > 1) return;

        throw new Error(
          "code has no resources but signature indicates they must be present",
        );
      }
    });
    const writeFile = vi.fn();

    const result = await prepareMacUpdatePackage({
      downloadedFiles: ["/cache/keep-notes-2.7.1-arm64-mac.zip"],
      tempRoot: "/tmp",
      makeTempDir: () => "/tmp/keep-notes-update",
      findAppBundle: () => appPath,
      runCommand,
      writeFile,
    });

    expect(result).toBe(appPath);
    expect(runCommand).toHaveBeenCalledWith("ditto", [
      "-x",
      "-k",
      "/cache/keep-notes-2.7.1-arm64-mac.zip",
      "/tmp/keep-notes-update",
    ]);
    expect(runCommand).toHaveBeenCalledWith("codesign", [
      "--verify",
      "--deep",
      "--strict",
      appPath,
    ]);
    expect(runCommand).toHaveBeenCalledWith("codesign", [
      "--force",
      "--deep",
      "--sign",
      "-",
      "--entitlements",
      "/tmp/keep-notes-update/entitlements.mac.plist",
      appPath,
    ]);
    expect(writeFile).toHaveBeenCalledWith(
      "/tmp/keep-notes-update/entitlements.mac.plist",
      expect.stringContaining("com.apple.security.cs.allow-jit"),
    );
  });

  it("uses a downloaded app path directly without extracting a zip", async () => {
    const runCommand = vi.fn(async () => undefined);

    const result = await prepareMacUpdatePackage({
      downloadedFiles: ["/cache/Keep Notes.app"],
      tempRoot: "/tmp",
      makeTempDir: () => "/tmp/keep-notes-update",
      findAppBundle: () => null,
      runCommand,
      writeFile: vi.fn(),
    });

    expect(result).toBe("/cache/Keep Notes.app");
    expect(runCommand).not.toHaveBeenCalledWith(
      "ditto",
      expect.arrayContaining(["/cache/Keep Notes.app"]),
    );
  });
});

describe.skipIf(process.platform === "win32")("prepareAppReplacement", () => {
  let root: string;
  let currentAppPath: string;
  let updateAppPath: string;
  const spawnScript = vi.fn<(args: string[]) => void>();

  function stubCommand(name: string, script: string) {
    writeFileSync(join(root, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }

  beforeEach(() => {
    spawnScript.mockClear();
    root = mkdtempSync(join(tmpdir(), "keep-notes-replace-"));
    currentAppPath = join(root, "Keep Notes's Test.app");
    updateAppPath = join(root, "Updated Test.app");
    mkdirSync(currentAppPath);
    mkdirSync(updateAppPath);
    writeFileSync(join(currentAppPath, "version"), "old");
    writeFileSync(join(updateAppPath, "version"), "new");
    // 脚本只操作临时目录中的假应用，替身记录打开的路径并加速等待。
    stubCommand("open", 'printf "%s" "$1" > "$LOG"');
    stubCommand("sleep", "exit 0");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function prepare() {
    return prepareAppReplacement({
      currentAppPath,
      updateAppPath,
      tempRoot: root,
      spawnScript,
    });
  }

  function runScript(processRunning = false) {
    const [args] = spawnScript.mock.calls[0];
    expect(args.slice(1)).toEqual([
      String(process.pid),
      currentAppPath,
      updateAppPath,
    ]);
    // 已被回收的子进程模拟旧进程退出，测试进程本身用于验证超时分支。
    const pid = processRunning
      ? process.pid
      : spawnSync("/bin/sh", ["-c", "exit 0"]).pid;
    const result = spawnSync(
      "/bin/sh",
      [args[0], String(pid), ...args.slice(2)],
      {
        cwd: root,
        env: { PATH: root + ":/bin:/usr/bin", LOG: join(root, "opened") },
        timeout: 10_000,
      },
    );
    expect(result.error).toBeUndefined();
    expect(
      readdirSync(root).some((entry) => entry.includes("keep-notes-update")),
    ).toBe(false);
    return result.status;
  }

  it("defers replacement until quit and launches the prepared app exactly once", () => {
    const launch = prepare();
    expect(spawnScript).not.toHaveBeenCalled();
    launch.start();
    launch.start();
    expect(spawnScript).toHaveBeenCalledOnce();
    expect(runScript()).toBe(0);
    expect(readFileSync(join(currentAppPath, "version"), "utf8")).toBe("new");
    expect(readFileSync(join(root, "opened"), "utf8")).toBe(currentAppPath);
  });

  it("cleans up a canceled replacement and ignores later calls", () => {
    const replacement = prepare();
    replacement.cancel();
    replacement.start();
    expect(spawnScript).not.toHaveBeenCalled();
    expect(
      readdirSync(root).some((entry) =>
        entry.startsWith("keep-notes-update-install-"),
      ),
    ).toBe(false);
  });

  it("times out without replacing or opening the app while the old process is alive", () => {
    prepare().start();
    expect(runScript(true)).toBe(1);
    expect(readFileSync(join(currentAppPath, "version"), "utf8")).toBe("old");
    expect(existsSync(join(root, "opened"))).toBe(false);
  });

  it.each([
    ["cp", "exit 1"],
    ["mv", 'case "$1" in */new.app) exit 1 ;; esac\nexec /bin/mv "$@"'],
    ["open", "exit 1"],
  ])("keeps the original bundle when %s fails", (command, script) => {
    stubCommand(command, script);
    prepare().start();
    expect(runScript()).toBe(1);
    expect(readFileSync(join(currentAppPath, "version"), "utf8")).toBe("old");
  });

  it("rejects an invalid bundle before requesting quit", () => {
    updateAppPath = join(root, "Invalid.app");
    writeFileSync(updateAppPath, "invalid");
    expect(prepare).toThrow("macOS 应用路径无效");
    expect(spawnScript).not.toHaveBeenCalled();
  });
});
