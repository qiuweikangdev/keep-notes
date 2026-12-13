import { simpleGit, SimpleGit, StatusResult, BranchSummary } from "simple-git";
import dayjs from "dayjs";
import { gitFailure } from "./git-failure";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getImageMimeType, MAX_IMAGE_BYTES } from "../shared/image-file";
import { CodeResult } from "../shared/types";
import type {
  ApiResponse,
  GitConfig,
  GitStatus,
  GitDiscardResult,
  GitBranch,
  GitCommitOptions,
  GitOperationResponse,
  GitDetectResult,
  GitCommitChangedFile,
  GitCommitDetail,
  GitCommitFileContent,
  GitCommitFileStatus,
  GitCommitLogItem,
  GitFileContentSource,
  GitFileContentResponse,
} from "../shared/types";

const GIT_REMOTE_TIMEOUT_MS = 120_000;
const GIT_SLOW_PUSH_MS = 3_000;

interface GitInstanceOptions {
  remote?: boolean;
  progress?: (event: { stage: string; progress: number }) => void;
}

// 获取 Git 实例
function getGitInstance(
  baseDir: string,
  options: GitInstanceOptions = {},
): SimpleGit {
  const git = simpleGit({
    baseDir,
    binary: "git",
    ...(options.progress ? { progress: options.progress } : {}),
    // 仅为当前 Git 子进程关闭路径转义，避免读取状态时反复写入 .git/config。
    config: [
      "core.quotepath=false",
      ...(options.remote
        ? [
            // 传输持续低于 1 B/s 时结束请求，连接及凭据等待由 block timeout 兜底。
            "http.lowSpeedLimit=1",
            "http.lowSpeedTime=30",
          ]
        : []),
    ],
    ...(options.remote
      ? {
          // simple-git 的 block timeout 是滚动超时，可同时覆盖无输出的凭据/网络卡死。
          timeout: { block: GIT_REMOTE_TIMEOUT_MS },
          // 只信任主进程已有的工具配置，不接收渲染进程传入的 SSH 或凭据命令。
          unsafe: {
            allowUnsafeSshCommand:
              process.env.GIT_SSH !== undefined ||
              process.env.GIT_SSH_COMMAND !== undefined,
            allowUnsafeAskPass:
              process.env.GIT_ASKPASS !== undefined ||
              process.env.SSH_ASKPASS !== undefined,
            allowUnsafePager:
              process.env.PAGER !== undefined ||
              process.env.GIT_PAGER !== undefined,
            allowUnsafeEditor:
              process.env.EDITOR !== undefined ||
              process.env.GIT_EDITOR !== undefined,
          },
        }
      : {}),
  });

  if (options.remote) {
    // env() 会替换整个子进程环境，必须保留代理、PATH 和 SSH agent 等配置。
    git.env({ ...process.env, GIT_TERMINAL_PROMPT: "0" });
  }

  return git;
}

const normalizeGitPath = (p: string) => p.replace(/\\/g, "/");

class GitImagePreviewError extends Error {}

async function readGitFileContent(
  git: SimpleGit,
  revision: string,
  filePath: string,
) {
  const mimeType = getImageMimeType(filePath);
  if (!mimeType) return git.raw(["show", revision]);

  // Git 图片必须读取原始字节，UTF-8 解码会破坏 PNG、ICO 等二进制文件。
  const size = Number((await git.raw(["cat-file", "-s", revision])).trim());
  if (!Number.isFinite(size) || size > MAX_IMAGE_BYTES) {
    throw new GitImagePreviewError("图片超过 20 MB，无法预览");
  }
  const buffer = await git.showBuffer([revision]).catch(() => {
    throw new GitImagePreviewError("读取图片版本失败");
  });
  if (buffer.byteLength > MAX_IMAGE_BYTES)
    throw new GitImagePreviewError("图片超过 20 MB，无法预览");
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

// 只在推送开始时取环境变量是否非空，不保存其内容，也不推断 Git 是否实际使用了代理。
function getGitPushEnvironmentFlags() {
  const env = process.env;
  return {
    // libcurl 的 HTTP 代理只认小写 http_proxy。NO_PROXY 仅声明排除项。
    hasProxyEnv: Boolean(
      env.http_proxy ||
      env.https_proxy ||
      env.HTTPS_PROXY ||
      env.all_proxy ||
      env.ALL_PROXY ||
      env.GIT_PROXY_COMMAND,
    ),
    hasSshAuthSock: Boolean(env.SSH_AUTH_SOCK),
    hasAskPassEnv: Boolean(env.GIT_ASKPASS || env.SSH_ASKPASS),
  };
}

async function measureGitOperation<T>(
  phase: "stage" | "commit" | "push" | "status",
  operation: () => Promise<T>,
  timings?: Record<string, number>,
): Promise<T> {
  const pushFlags = phase === "push" ? getGitPushEnvironmentFlags() : undefined;
  const startedAt = performance.now();
  let success = false;
  try {
    const result = await operation();
    success = true;
    return result;
  } finally {
    // 慢推送或失败时补充布尔标志，避免远程地址、文件名或凭据进入诊断日志。
    const elapsedMs = performance.now() - startedAt;
    const durationMs = Math.round(elapsedMs);
    if (phase !== "status" || durationMs >= 1_000 || !success) {
      console.info("[Git operation]", {
        phase,
        durationMs,
        success,
        ...timings,
        ...(!success || elapsedMs >= GIT_SLOW_PUSH_MS ? pushFlags : undefined),
      });
    }
  }
}

async function pushHead(dirPath: string): Promise<void> {
  const timings: Record<string, number> = {};
  await measureGitOperation(
    "push",
    async () => {
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      const git = getGitInstance(dirPath, {
        remote: true,
        // simple-git 为管道输出开启 --progress，传输中的进度也会重置无输出超时。
        progress: ({ stage, progress }) => {
          if (
            stage !== "counting" &&
            stage !== "compressing" &&
            stage !== "writing"
          )
            return;
          const ms = elapsed();
          timings.firstProgressMs ??= ms;
          if (progress === 100) timings[stage + "DoneMs"] = ms;
        },
      });
      try {
        // 直接推送 HEAD。无进度输出时仅记录总时长，不将等待归因于网络。
        await git.raw(["push", "origin", "HEAD"]);
      } finally {
        if (timings.writingDoneMs !== undefined) {
          timings.afterWritingMs = elapsed() - timings.writingDoneMs;
        }
      }
    },
    timings,
  );
}

const getGitErrorMessage = (e: unknown) =>
  e instanceof Error ? e.toString() : String(e);

const toCommitFileStatus = (statusCode: string): GitCommitFileStatus => {
  const status = statusCode.charAt(0);
  if (
    status === "A" ||
    status === "M" ||
    status === "D" ||
    status === "R" ||
    status === "C" ||
    status === "U"
  ) {
    return status;
  }
  return "M";
};

const readCommitFileContent = async (
  git: SimpleGit,
  ref: string,
  filePath: string,
) => {
  // 新增或删除的空侧由调用处明确判断，其他版本读取失败不能伪装成空文件。
  return readGitFileContent(
    git,
    `${ref}:${normalizeGitPath(filePath)}`,
    filePath,
  );
};

// 检测是否为 Git 仓库
export async function detectGitRepo(
  dirPath: string,
): Promise<ApiResponse<GitDetectResult>> {
  try {
    const git = getGitInstance(dirPath);
    const isRepo = await git.checkIsRepo();
    // 通常工作区本身就是仓库根目录。仅缺少根标记时再向 Git 确认相对前缀。
    const isSubdirectory =
      isRepo &&
      !(await fs.stat(path.join(dirPath, ".git")).catch(() => null)) &&
      !!(await git.revparse(["--show-prefix"]));
    return {
      code: CodeResult.Success,
      data: {
        isGitRepo: isRepo,
        currentPath: dirPath,
        isSubdirectory,
      },
    };
  } catch (e: any) {
    return {
      code: CodeResult.Fail,
      message: e.toString(),
      data: {
        isGitRepo: false,
        currentPath: dirPath,
      },
    };
  }
}

// 获取当前分支
export async function getCurrentBranch(
  dirPath: string,
): Promise<ApiResponse<string>> {
  try {
    const git = getGitInstance(dirPath);
    const branch = await git.branchLocal();
    return {
      code: CodeResult.Success,
      data: branch.current,
    };
  } catch (e: any) {
    return {
      code: CodeResult.Fail,
      message: e.toString(),
    };
  }
}

// 获取所有分支
export async function getBranches(
  dirPath: string,
): Promise<ApiResponse<GitBranch[]>> {
  try {
    const git = getGitInstance(dirPath);
    const branchSummary: BranchSummary = await git.branchLocal();
    const branches: GitBranch[] = branchSummary.all.map((branchName) => ({
      name: branchName,
      current: branchName === branchSummary.current,
    }));
    return {
      code: CodeResult.Success,
      data: branches,
    };
  } catch (e: any) {
    return {
      code: CodeResult.Fail,
      message: e.toString(),
    };
  }
}

// 切换分支
export async function switchBranch(
  dirPath: string,
  branchName: string,
): Promise<ApiResponse> {
  try {
    const git = getGitInstance(dirPath);
    await git.checkout(branchName);
    return {
      code: CodeResult.Success,
      message: `已切换到分支: ${branchName}`,
    };
  } catch (e: any) {
    return {
      code: CodeResult.Fail,
      message: e.toString(),
    };
  }
}

// 创建新分支
export async function createBranch(
  dirPath: string,
  branchName: string,
): Promise<ApiResponse> {
  try {
    const git = getGitInstance(dirPath);
    await git.checkoutLocalBranch(branchName);
    return {
      code: CodeResult.Success,
      message: `已创建并切换到分支: ${branchName}`,
    };
  } catch (e: any) {
    return {
      code: CodeResult.Fail,
      message: e.toString(),
    };
  }
}

// 重命名本地分支
export async function renameBranch(
  dirPath: string,
  branchName: string,
  nextBranchName: string,
): Promise<ApiResponse> {
  try {
    const currentName = branchName.trim();
    const nextName = nextBranchName.trim();
    if (!currentName || !nextName) {
      return {
        code: CodeResult.Fail,
        message: "分支名称不能为空",
      };
    }
    if (currentName === nextName) {
      return {
        code: CodeResult.Success,
        message: `分支名称未变化: ${currentName}`,
      };
    }

    const git = getGitInstance(dirPath);
    await git.raw(["branch", "-m", currentName, nextName]);
    return {
      code: CodeResult.Success,
      message: `已将分支 ${currentName} 重命名为 ${nextName}`,
    };
  } catch (e: unknown) {
    return {
      code: CodeResult.Fail,
      message: getGitErrorMessage(e),
    };
  }
}

// 安全删除本地分支，未合并分支由 Git 拒绝删除。
export async function deleteBranch(
  dirPath: string,
  branchName: string,
): Promise<ApiResponse> {
  try {
    const name = branchName.trim();
    if (!name) {
      return {
        code: CodeResult.Fail,
        message: "分支名称不能为空",
      };
    }

    const git = getGitInstance(dirPath);
    const branchSummary = await git.branchLocal();
    if (branchSummary.current === name) {
      return {
        code: CodeResult.Fail,
        message: "不能删除当前分支，请先切换到其他分支",
      };
    }

    await git.deleteLocalBranch(name);
    return {
      code: CodeResult.Success,
      message: `已删除分支: ${name}`,
    };
  } catch (e: unknown) {
    return {
      code: CodeResult.Fail,
      message: getGitErrorMessage(e),
    };
  }
}

// 获取 Git 状态
export async function getStatus(
  dirPath: string,
): Promise<ApiResponse<GitStatus>> {
  try {
    const git = getGitInstance(dirPath);
    const status: StatusResult = await measureGitOperation("status", async () =>
      git.status(),
    );

    // 确保路径使用正斜杠
    const normalizePath = (p: string) => p.replace(/\\/g, "/");

    return {
      code: CodeResult.Success,
      data: {
        current: status.current || "",
        tracking: status.tracking || "",
        files: status.files.map((f) => ({
          path: normalizePath(f.path),
          index: f.index,
          working_dir: f.working_dir,
        })),
        ahead: status.ahead,
        behind: status.behind,
        created: status.created.map(normalizePath),
        not_added: status.not_added.map(normalizePath),
        modified: status.modified.map(normalizePath),
        deleted: status.deleted.map(normalizePath),
        renamed: status.renamed.map((r) => ({
          from: normalizePath(r.from),
          to: normalizePath(r.to),
        })),
        staged: status.staged.map(normalizePath),
        conflicted: status.conflicted.map(normalizePath),
      },
    };
  } catch (e: any) {
    return {
      code: CodeResult.Fail,
      message: e.toString(),
    };
  }
}

// 添加文件到暂存区
export async function addFiles(
  dirPath: string,
  files: string[],
): Promise<GitOperationResponse> {
  try {
    const git = getGitInstance(dirPath);
    const paths = files.map(normalizeGitPath);
    const error = await validateWorkingTreePaths(git, paths);
    if (error) return { code: CodeResult.Fail, message: error };
    await git.add(paths.length ? ["--", ...paths.map(literalGitPath)] : ".");
    return {
      code: CodeResult.Success,
      message: "文件已添加到暂存区",
    };
  } catch (e: unknown) {
    return gitFailure(e, "暂存");
  }
}

// 取消文件暂存
export async function unstageFiles(
  dirPath: string,
  files: string[],
): Promise<GitOperationResponse> {
  try {
    const git = getGitInstance(dirPath);
    const paths = files.map(normalizeGitPath);
    const error = await validateWorkingTreePaths(git, paths);
    if (error) return { code: CodeResult.Fail, message: error };
    await git.reset(["HEAD", "--", ...paths.map(literalGitPath)]);
    return {
      code: CodeResult.Success,
      message: "已取消暂存",
    };
  } catch (e: unknown) {
    return gitFailure(e, "取消暂存");
  }
}

// 提交更改
export async function commit(
  dirPath: string,
  options: GitCommitOptions,
): Promise<GitOperationResponse> {
  let committed = false;
  try {
    const git = getGitInstance(dirPath);
    const commitMessage =
      options.message || dayjs().format("YYYY-MM-DD HH:mm:ss");
    const files = options.files?.map(normalizeGitPath);
    if (!files || files.length > 0) {
      const error = await validateWorkingTreePaths(git, files ?? []);
      if (error) return { code: CodeResult.Fail, message: error };
    }

    // 未指定文件时包含全部工作区更改；空数组表示仅提交当前暂存区，避免部分暂存文件被重新完整暂存。
    if (files === undefined) {
      await measureGitOperation("stage", async () => git.add("."));
    } else if (files.length > 0) {
      await measureGitOperation("stage", async () =>
        git.add(["--", ...files.map(literalGitPath)]),
      );
    }

    // 提交
    await measureGitOperation("commit", async () => git.commit(commitMessage));
    committed = true;

    // 如果需要推送
    if (options.push) {
      await pushHead(dirPath);
    }

    return {
      code: CodeResult.Success,
      message: options.push ? "提交并推送成功" : "提交成功",
    };
  } catch (e: unknown) {
    if (committed) {
      const failure = gitFailure(e, "推送");
      return {
        ...failure,
        committed: true,
        message: "提交成功，" + failure.message,
      };
    }
    return gitFailure(e, "提交");
  }
}

// 推送到远程
export async function push(dirPath: string): Promise<GitOperationResponse> {
  try {
    await pushHead(dirPath);
    return {
      code: CodeResult.Success,
      message: "推送成功",
    };
  } catch (e: unknown) {
    return gitFailure(e, "推送");
  }
}

// 从远程拉取
export async function pull(dirPath: string): Promise<GitOperationResponse> {
  try {
    const git = getGitInstance(dirPath, { remote: true });
    await git.pull();
    return {
      code: CodeResult.Success,
      message: "拉取成功",
    };
  } catch (e: unknown) {
    return gitFailure(e, "拉取");
  }
}

// 获取 Git 提交历史
export async function getCommitHistory(
  dirPath: string,
  skip = 0,
  limit = 5,
): Promise<ApiResponse<GitCommitLogItem[]>> {
  try {
    const git = getGitInstance(dirPath);
    const safeSkip = Math.max(0, skip);
    const safeLimit = Math.max(1, limit);
    const output = await git.raw([
      "log",
      `--skip=${safeSkip}`,
      `--max-count=${safeLimit}`,
      "--date=iso-strict",
      "--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%ad%x1f%s",
    ]);

    // 使用不可见分隔符解析，避免提交信息中的空格影响字段拆分。
    const commits = output
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [hash, shortHash, authorName, authorEmail, date, subject] =
          line.split("\x1f");
        return {
          hash,
          shortHash,
          authorName,
          authorEmail,
          date,
          subject,
        };
      });

    return {
      code: CodeResult.Success,
      data: commits,
    };
  } catch (e: unknown) {
    const message = getGitErrorMessage(e);
    if (
      message.includes("does not have any commits") ||
      message.includes("your current branch") ||
      message.includes("ambiguous argument 'HEAD'")
    ) {
      return {
        code: CodeResult.Success,
        data: [],
      };
    }

    return {
      code: CodeResult.Fail,
      message,
    };
  }
}

// 获取 Git 提交详情
export async function getCommitDetail(
  dirPath: string,
  hash: string,
): Promise<ApiResponse<GitCommitDetail>> {
  try {
    const git = getGitInstance(dirPath);
    const metadataOutput = await git.raw([
      "show",
      "--quiet",
      "--date=iso-strict",
      "--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%ad%x1f%s%x1e%B",
      hash,
    ]);
    const [metadataRaw, body = ""] = metadataOutput.split("\x1e");
    const [
      fullHash,
      shortHash,
      parentsRaw,
      authorName,
      authorEmail,
      committerName,
      committerEmail,
      date,
      subject,
    ] = metadataRaw.split("\x1f");
    const statusOutput = await git.raw([
      "show",
      "--name-status",
      "--format=",
      "--find-renames",
      hash,
    ]);
    const numstatOutput = await git.raw([
      "show",
      "--numstat",
      "--format=",
      "--find-renames",
      hash,
    ]);
    const statsByPath = new Map<
      string,
      Pick<GitCommitChangedFile, "additions" | "deletions">
    >();

    // numstat 提供每个文件的增删行数，二进制文件会返回 "-"，统一按 0 处理。
    numstatOutput
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((line) => {
        const parts = line.split("\t");
        if (parts.length < 3) return;

        const additions = Number.parseInt(parts[0], 10);
        const deletions = Number.parseInt(parts[1], 10);
        const filePath = normalizeGitPath(parts[parts.length - 1]);
        statsByPath.set(filePath, {
          additions: Number.isFinite(additions) ? additions : 0,
          deletions: Number.isFinite(deletions) ? deletions : 0,
        });
      });

    // name-status 负责识别 A/M/D/R 等状态，重命名记录包含 old/new 两个路径。
    const files: GitCommitChangedFile[] = statusOutput
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split("\t");
        const status = toCommitFileStatus(parts[0] || "M");
        const oldPath =
          status === "R" || status === "C"
            ? normalizeGitPath(parts[1] || "")
            : undefined;
        const filePath = normalizeGitPath(
          status === "R" || status === "C" ? parts[2] || "" : parts[1] || "",
        );
        const stats = statsByPath.get(filePath) || {
          additions: 0,
          deletions: 0,
        };

        return {
          path: filePath,
          oldPath,
          status,
          additions: stats.additions,
          deletions: stats.deletions,
        };
      });

    return {
      code: CodeResult.Success,
      data: {
        hash: fullHash,
        shortHash,
        parents: parentsRaw ? parentsRaw.split(" ").filter(Boolean) : [],
        authorName,
        authorEmail,
        committerName,
        committerEmail,
        date,
        subject,
        body: body.trim(),
        files,
      },
    };
  } catch (e: unknown) {
    return {
      code: CodeResult.Fail,
      message: getGitErrorMessage(e),
    };
  }
}

// 获取提交中文件变更前后的内容
export async function getCommitFileContent(
  dirPath: string,
  hash: string,
  filePath: string,
  status: GitCommitFileStatus,
  oldPath?: string,
): Promise<ApiResponse<GitCommitFileContent>> {
  try {
    const git = getGitInstance(dirPath);
    const parentsOutput = await git.raw([
      "rev-list",
      "--parents",
      "-n",
      "1",
      hash,
    ]);
    const [, firstParent] = parentsOutput.trim().split(/\s+/);
    const contentPath = normalizeGitPath(filePath);
    const previousPath = normalizeGitPath(oldPath || filePath);

    // 历史记录对比以第一父提交为基准；新增/删除文件分别用空内容表示另一侧。
    const oldContent =
      firstParent && status !== "A"
        ? await readCommitFileContent(git, firstParent, previousPath)
        : "";
    const newContent =
      status !== "D" ? await readCommitFileContent(git, hash, contentPath) : "";

    return {
      code: CodeResult.Success,
      data: {
        oldContent,
        newContent,
      },
    };
  } catch (e: unknown) {
    return {
      code: CodeResult.Fail,
      message:
        e instanceof GitImagePreviewError
          ? e.message
          : "读取提交文件版本失败，请重新加载历史。",
    };
  }
}

// 获取文件差异
export async function getFileDiff(
  dirPath: string,
  filePath: string,
): Promise<ApiResponse<string>> {
  try {
    const git = getGitInstance(dirPath);
    const diff = await git.diff([filePath]);
    return {
      code: CodeResult.Success,
      data: diff,
    };
  } catch (e: any) {
    return {
      code: CodeResult.Fail,
      message: e.toString(),
    };
  }
}

// 获取文件在 HEAD 或暂存区中的内容
export async function getFileHeadContent(
  dirPath: string,
  filePath: string,
  source: GitFileContentSource = "HEAD",
): Promise<GitFileContentResponse> {
  try {
    const git = getGitInstance(dirPath);
    const relativePath = path.isAbsolute(filePath)
      ? path.relative(dirPath, filePath)
      : filePath;
    const gitPath = relativePath.replace(/\\/g, "/");
    const revision = source === "INDEX" ? "" : "HEAD";
    const content = await readGitFileContent(
      git,
      `${revision}:${gitPath}`,
      gitPath,
    );

    return {
      code: CodeResult.Success,
      data: content,
    };
  } catch (e: unknown) {
    return {
      code: CodeResult.Fail,
      message: String(e),
      ...(e instanceof GitImagePreviewError ? { imagePreviewError: true } : {}),
    };
  }
}

// porcelain 始终返回仓库根相对路径，但 checkout、add 与文件系统写入基于当前目录。
// 即使是链接工作树，也可通过 show-prefix 识别是否正处于仓库根目录。
async function validateWorkingTreePaths(git: SimpleGit, paths: string[]) {
  if (
    paths.some(
      (file) =>
        /^(?:[a-z]:|\/)/i.test(file) ||
        file.split("/").some((part) => !part || part === "." || part === ".."),
    )
  )
    return "文件路径无效，请刷新后重试";
  if (await git.revparse(["--show-prefix"])) {
    return "当前工作区是仓库子目录，请先打开仓库根目录再操作";
  }
  return null;
}

function literalGitPath(file: string) {
  return ":(literal)" + file;
}

// 放弃更改
export async function discardWorkingTreeFiles(
  dirPath: string,
  files: string[],
): Promise<ApiResponse<GitDiscardResult>> {
  try {
    const paths = [...new Set(files.map(normalizeGitPath))];
    if (!paths.length)
      return { code: CodeResult.Fail, message: "请选择要放弃的文件" };
    const git = getGitInstance(dirPath);
    const validationError = await validateWorkingTreePaths(git, paths);
    if (validationError)
      return { code: CodeResult.Fail, message: validationError };
    const status = await git.status();
    // 精确匹配工作区列，避免过时的文件路径已变成目录时递归恢复其全部子项。
    const changes = new Map(
      status.files.map((file) => [file.path, file.working_dir]),
    );
    const result: GitDiscardResult = { restored: [], deleted: [], failed: [] };
    const tracked: string[] = [];
    // 未跟踪文件单独删除。其余只从暂存区恢复工作区，不影响已暂存的改动。
    for (const file of paths) {
      const change = changes.get(file);
      if (change !== "?") {
        if (!change || change === " ") {
          (result.unchanged ??= []).push(file);
          result.failed.push(file);
        } else if (change === "!" || change === "U") {
          result.failed.push(file);
        } else {
          tracked.push(file);
        }
        continue;
      }
      try {
        await fs.unlink(path.join(dirPath, file));
        result.deleted.push(file);
      } catch {
        result.failed.push(file);
      }
    }

    const restore = async (batch: string[]) => {
      try {
        // 文件名中的通配符或路径规格前缀不能扩大用户选择的范围。
        await git.checkout(["--", ...batch.map(literalGitPath)]);
        result.restored.push(...batch);
      } catch (error) {
        // 仅在 Git 明确报告单个路径问题时二分定位。索引锁、磁盘错误等全局失败不重试。
        if (
          !/pathspec .*did not match|path .* is unmerged/i.test(
            getGitErrorMessage(error),
          )
        )
          throw error;
        if (batch.length === 1) return;
        const middle = Math.floor(batch.length / 2);
        await restore(batch.slice(0, middle));
        await restore(batch.slice(middle));
      }
    };
    let restoreError = "";
    try {
      for (let i = 0; i < tracked.length; i += 100) {
        await restore(tracked.slice(i, i + 100));
      }
    } catch (error) {
      restoreError = /index\.lock|another git process/i.test(
        getGitErrorMessage(error),
      )
        ? "，仓库正在被其他 Git 操作占用，请稍后重试"
        : "";
    }
    const restored = new Set(result.restored);
    for (const file of tracked) {
      if (!restored.has(file)) result.failed.push(file);
    }
    const failures = result.failed.length;
    return {
      code: failures ? CodeResult.Fail : CodeResult.Success,
      message: failures
        ? `已放弃 ${paths.length - failures}/${paths.length} 个文件的更改，${failures} 个失败${restoreError}`
        : "已放弃工作区更改",
      data: result,
    };
  } catch {
    return { code: CodeResult.Fail, message: "读取工作区状态失败，未放弃更改" };
  }
}

export async function discardChanges(
  dirPath: string,
  filePath: string,
): Promise<ApiResponse> {
  const { code, message } = await discardWorkingTreeFiles(dirPath, [filePath]);
  return { code, message };
}

// 打开文件
export async function openFile(
  dirPath: string,
  filePath: string,
): Promise<ApiResponse<string>> {
  try {
    const path = require("path");
    const fullPath = path.join(dirPath, filePath);
    return {
      code: CodeResult.Success,
      data: fullPath,
    };
  } catch (e: any) {
    return {
      code: CodeResult.Fail,
      message: e.toString(),
    };
  }
}

// 保留原有的 download 和 upload 函数以保持向后兼容
export async function download(
  gitConfig: GitConfig,
): Promise<GitOperationResponse> {
  const git = getGitInstance(gitConfig.localPath, { remote: true });
  try {
    const isRepo = await git.checkIsRepo();
    if (!isRepo) {
      await git.clone(gitConfig.repoUrl, gitConfig.localPath);
    } else {
      await git.pull();
    }
    return {
      code: CodeResult.Success,
      message: "下载成功！",
    };
  } catch (e: unknown) {
    return gitFailure(e, "下载");
  }
}

export async function upload(
  gitConfig: GitConfig,
): Promise<GitOperationResponse> {
  // 只有进入推送后连接中断，才需要提示用户确认远端是否已收到提交。
  let phase: "上传" | "拉取" | "暂存" | "提交" | "推送" = "上传";
  try {
    const git = getGitInstance(gitConfig.localPath, { remote: true });
    const isRepo = await git.checkIsRepo();
    const commitMessage = dayjs().format("YYYY-MM-DD HH:mm:ss");

    if (!isRepo) {
      await git
        .init()
        .addConfig("user.name", gitConfig.username)
        .addConfig("user.email", gitConfig.email);
    } else {
      const status = await git.status();
      if (status.files.length === 0) {
        return {
          code: CodeResult.Fail,
          message: "没有文件发生变化",
        };
      }
    }

    // Git 的拉取、暂存、提交和推送彼此依赖，并发执行会产生索引锁竞争或推送到旧提交。
    phase = "拉取";
    await git.pull();
    phase = "上传";
    await git.addConfig("user.name", gitConfig.username);
    await git.addConfig("user.email", gitConfig.email);
    phase = "暂存";
    await git.add(".");
    phase = "提交";
    await git.commit(commitMessage);
    phase = "推送";
    await pushHead(gitConfig.localPath);

    return {
      code: CodeResult.Success,
      message: "上传成功！",
    };
  } catch (e: unknown) {
    const failure = gitFailure(e, phase);
    if (phase !== "推送") return failure;
    return {
      ...failure,
      committed: true,
      message: "提交成功，" + failure.message,
    };
  }
}
