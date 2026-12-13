import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

const AD_HOC_ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>com.apple.security.cs.allow-jit</key>
    <true/>
    <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
    <true/>
    <key>com.apple.security.cs.allow-dyld-environment-variables</key>
    <true/>
  </dict>
</plist>
`;

type RunCommand = (command: string, args: string[]) => Promise<void>;

interface PrepareMacUpdatePackageOptions {
  downloadedFiles: string[];
  tempRoot: string;
  makeTempDir?: (prefix: string) => string;
  findAppBundle?: (rootPath: string) => string | null;
  runCommand?: RunCommand;
  writeFile?: (filePath: string, content: string) => void;
}

interface PrepareAppReplacementOptions {
  updateAppPath: string;
  currentAppPath: string;
  tempRoot: string;
  spawnScript?: (args: string[]) => void;
}

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(
        new Error(
          `${command} ${args.join(" ")} failed with code ${code}: ${stderr}`,
        ),
      );
    });
  });
}

export function findFirstAppBundle(rootPath: string): string | null {
  const entries = readdirSync(rootPath, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isDirectory() && entry.name.endsWith(".app")) {
      return join(rootPath, entry.name);
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const found = findFirstAppBundle(join(rootPath, entry.name));
    if (found) return found;
  }

  return null;
}

async function ensureLocalAdHocSignature(
  appPath: string,
  options: Required<
    Pick<
      PrepareMacUpdatePackageOptions,
      "makeTempDir" | "runCommand" | "writeFile"
    >
  > & {
    tempRoot: string;
  },
): Promise<void> {
  try {
    await options.runCommand("codesign", [
      "--verify",
      "--deep",
      "--strict",
      appPath,
    ]);
    return;
  } catch {
    const signTempDir = options.makeTempDir(
      join(options.tempRoot, "keep-notes-sign-"),
    );
    const entitlementsPath = join(signTempDir, "entitlements.mac.plist");

    // 无 Apple 开发者证书时，使用本机 ad-hoc 签名重建资源封口，避开 ShipIt 的证书要求。
    options.writeFile(entitlementsPath, AD_HOC_ENTITLEMENTS);
    await options.runCommand("codesign", [
      "--force",
      "--deep",
      "--sign",
      "-",
      "--entitlements",
      entitlementsPath,
      appPath,
    ]);
    await options.runCommand("codesign", [
      "--verify",
      "--deep",
      "--strict",
      appPath,
    ]);
  }
}

export async function prepareMacUpdatePackage({
  downloadedFiles,
  tempRoot,
  makeTempDir = (prefix) => mkdtempSync(prefix),
  findAppBundle = findFirstAppBundle,
  runCommand: run = runCommand,
  writeFile = writeFileSync,
}: PrepareMacUpdatePackageOptions): Promise<string> {
  const directAppPath = downloadedFiles.find((file) => file.endsWith(".app"));
  if (directAppPath) {
    await ensureLocalAdHocSignature(directAppPath, {
      tempRoot,
      makeTempDir,
      runCommand: run,
      writeFile,
    });
    return directAppPath;
  }

  const zipPath = downloadedFiles.find((file) => file.endsWith(".zip"));
  if (!zipPath) {
    throw new Error("未找到可安装的 macOS 更新包。");
  }

  const extractDir = makeTempDir(join(tempRoot, "keep-notes-update-"));
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  await run("ditto", ["-x", "-k", zipPath, extractDir]);

  const updateAppPath = findAppBundle(extractDir);
  if (!updateAppPath) {
    throw new Error("macOS 更新包中未找到 .app 应用。");
  }

  await ensureLocalAdHocSignature(updateAppPath, {
    tempRoot: extractDir,
    makeTempDir,
    runCommand: run,
    writeFile,
  });

  return updateAppPath;
}

function spawnDetachedScript(args: string[]): void {
  spawn("/bin/sh", args, {
    detached: true,
    stdio: "ignore",
    cwd: "/",
    env: { ...process.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
  }).unref();
}

const REPLACEMENT_SCRIPT = `#!/bin/sh
set -eu
pid=$1
current=$2
update=$3
rm -f "$0"
rmdir "$(dirname "$0")"

# 旧进程仍持有单实例锁时不能替换或重启，超时后保留原应用。
remaining=30
while kill -0 "$pid" 2>/dev/null; do
  [ "$remaining" -gt 0 ] || exit 1
  sleep 1
  remaining=$((remaining - 1))
done

# 先复制到目标所在卷，再通过同卷重命名切换。回退失败时保留备份。
[ -d "$current" ] && [ -d "$update" ] || exit 1
stage=$(mktemp -d "$(dirname "$current")/.keep-notes-update.XXXXXX")
trap 'if [ ! -e "$stage/previous.app" ]; then rm -rf "$stage"; fi' EXIT
cp -R "$update" "$stage/new.app"
mv "$current" "$stage/previous.app"
if mv "$stage/new.app" "$current"; then
  if open "$current"; then
    rm -rf "$stage/previous.app"
    exit 0
  fi
  mv "$current" "$stage/new.app"
fi
mv "$stage/previous.app" "$current"
exit 1
`;

// 退出前检查目标和写入脚本，只有收到最终 quit 事件才启动替换进程。
export function prepareAppReplacement({
  updateAppPath,
  currentAppPath,
  tempRoot,
  spawnScript = spawnDetachedScript,
}: PrepareAppReplacementOptions) {
  for (const path of [currentAppPath, updateAppPath]) {
    if (
      !isAbsolute(path) ||
      !path.endsWith(".app") ||
      !lstatSync(path).isDirectory()
    ) {
      throw new Error("macOS 应用路径无效。");
    }
    accessSync(path, constants.R_OK);
  }
  accessSync(dirname(currentAppPath), constants.W_OK);
  const tmpDir = mkdtempSync(join(tempRoot, "keep-notes-update-install-"));
  const scriptPath = join(tmpDir, "replace.sh");
  try {
    writeFileSync(scriptPath, REPLACEMENT_SCRIPT);
  } catch (error) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
  let pending = true;
  return {
    start() {
      if (!pending) return;
      pending = false;
      spawnScript([
        scriptPath,
        String(process.pid),
        currentAppPath,
        updateAppPath,
      ]);
    },
    cancel() {
      if (!pending) return;
      pending = false;
      rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}
