import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodeResult } from "../shared/types";
import { runGitWrite } from "./git-operation";

describe("repository write coordination", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), "keep-git-operations-"));
    await fs.mkdir(path.join(root, ".git"));
    await fs.mkdir(path.join(root, "notes"));
    await fs.mkdir(path.join(root, "second", ".git"), { recursive: true });
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("rejects a second push from another window or subdirectory until the first settles", async () => {
    let finish!: () => void;
    const deferred = new Promise<void>((done) => {
      finish = done;
    });
    const upload = vi.fn(() => deferred);
    const first = runGitWrite(root, upload);
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());
    const next = vi.fn(async () => "done");
    for (const dir of [root, path.join(root, "notes")]) {
      expect(await runGitWrite(dir, next)).toMatchObject({
        code: CodeResult.Fail,
        errorKind: "busy",
      });
    }
    expect(next).not.toHaveBeenCalled();
    expect(await runGitWrite(path.join(root, "second"), next)).toBe("done");
    finish();
    await first;
    expect(await runGitWrite(root, next)).toBe("done");
  });

  it("releases the lock even when an IPC handler throws", async () => {
    await expect(
      runGitWrite(root, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await runGitWrite(root, async () => "retry")).toBe("retry");
  });
});
