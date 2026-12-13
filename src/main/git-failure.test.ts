import { describe, expect, it } from "vitest";
import { CodeResult } from "../shared/types";
import { gitFailure } from "./git-failure";

describe("Git permission failures", () => {
  it.each([
    ["暂存", "error: open('note.md'): Permission denied"],
    [
      "取消暂存",
      "fatal: Unable to create '.git/index.lock': Permission denied",
    ],
    ["提交", "error: unable to write file: Access is denied"],
    ["拉取", "fatal: cannot open '.git/FETCH_HEAD': Permission denied"],
  ] as const)(
    "reports local file permissions during %s",
    (operation, reason) => {
      const result = gitFailure(new Error(reason), operation);
      expect(result).toMatchObject({
        code: CodeResult.Fail,
        errorKind: "other",
        message: expect.stringContaining("本地"),
      });
      expect(result.message).not.toContain(reason);
    },
  );

  it.each([
    ["remote: Permission denied", "credentials"],
    ["remote: HTTP Basic: Access denied", "credentials"],
    ["fatal: Authentication failed", "credentials"],
    ["Permission denied (publickey).", "ssh"],
    ["fatal: unable to create .git/index.lock: File exists", "locked"],
  ])("keeps the cause of %s", (reason, errorKind) => {
    const result = gitFailure(new Error(reason), "推送");
    expect(result.errorKind).toBe(errorKind);
    expect(result.message).not.toContain(reason);
  });
});
