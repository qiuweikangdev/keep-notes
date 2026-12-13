import {
  CodeResult,
  type GitErrorKind,
  type GitOperationResponse,
} from "../shared/types";

type Operation =
  | "提交"
  | "推送"
  | "拉取"
  | "上传"
  | "下载"
  | "暂存"
  | "取消暂存";

const failures: [RegExp, GitErrorKind, string][] = [
  [
    /could not resolve proxy|proxy authentication|proxy connect|407 proxy/i,
    "proxy",
    "无法连接代理或代理认证失败，请检查 Git 代理设置。",
  ],
  [
    /publickey|host key verification|ssh:.*permission denied|ssh agent/i,
    "ssh",
    "SSH 验证失败，请检查主机信任、密钥和 SSH 代理。",
  ],
  [
    /terminal prompts disabled|could not read (username|password)|authentication failed|(?:remote:|http basic:).*(?:access denied|permission denied|permission to .+ denied)|error: 40[13]/i,
    "credentials",
    "远程认证失败，请检查 Git 凭据和仓库访问权限。",
  ],
  // 远端认证和 SSH 已在上面识别。包括 index.lock 在内的本地文件可能因权限不足而无法写入。
  [
    /access (?:is )?denied|permission denied|operation not permitted|\b(?:EACCES|EPERM)\b/i,
    "other",
    "请检查本地仓库和文件的读写权限。",
  ],
  [
    /index\.lock|another git process|cannot lock ref.*file exists/i,
    "locked",
    "仓库正在被其他 Git 操作占用，请稍后重试。",
  ],
  [
    /hook (declined|failed)|pre-(commit|push|receive)|commit-msg|husky.*failed/i,
    "hook",
    "Git 钩子未通过，请检查仓库的校验要求。",
  ],
  [
    /non-fast-forward|fetch first|rejected|failed to push some refs.*remote contains work/i,
    "rejected",
    "远端拒绝了推送，请核对远程分支的最新提交和保护规则。",
  ],
  [
    /not appear to be a git repository|repository .*not found|no configured push destination|src refspec|not currently on a branch|no tracking information/i,
    "remote",
    "请检查远程仓库、当前分支及其关联设置。",
  ],
  [
    /timeout|timed out|operation too slow|超时/i,
    "timeout",
    "连接超时，请检查网络和代理。",
  ],
  [
    /remote end hung up|unexpected disconnect|connection (?:reset|closed)|broken pipe|rpc failed|early eof/i,
    "interrupted",
    "与远程仓库的连接中断。",
  ],
  [
    /could not resolve host|could not resolve hostname|failed to connect|couldn't connect|network (?:is )?un(?:available|reachable)|connection refused/i,
    "network",
    "无法连接远程仓库，请检查网络和代理后重试。",
  ],
];

// Git 的原始输出可能包含带认证信息的远程地址，只向界面发送归类后的说明。
export function gitFailure(
  error: unknown,
  operation: Operation,
): GitOperationResponse {
  const text = error instanceof Error ? error.message : String(error);
  const match = failures.find(([pattern]) => pattern.test(text));
  const errorKind = match?.[1] ?? "other";
  const unknown =
    (operation === "推送" || operation === "上传") &&
    (errorKind === "timeout" || errorKind === "interrupted");
  const message = match?.[2] ?? "请检查仓库状态和 Git 配置后重试。";
  return {
    code: CodeResult.Fail,
    errorKind,
    ...(unknown ? { resultUnknown: true } : {}),
    message: unknown
      ? message + "推送结果尚未确认，请先核对远程分支再重试。"
      : operation + "失败。" + message,
  };
}
