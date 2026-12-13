import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useElectron } from "@/hooks/use-electron";
import { CodeResult } from "@shared/types";
import { detectGitRepo } from "./detect-git-repo";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("shares only concurrent detections of the same root across hook consumers", async () => {
  const detect = vi.fn(async (root: string) => ({
    code: CodeResult.Success,
    data: { isGitRepo: root === "/a", currentPath: root },
  }));
  vi.stubGlobal("gitAPI", { detect });
  const first = renderHook(useElectron);
  const second = renderHook(useElectron);
  const [a, copy, b] = await Promise.all([
    first.result.current.detectGitRepo("/a"),
    second.result.current.detectGitRepo("/a"),
    second.result.current.detectGitRepo("/b"),
  ]);
  expect(detect).toHaveBeenCalledTimes(2);
  expect(copy).toEqual(a);
  expect(a.data?.isGitRepo).toBe(true);
  expect(b.data?.isGitRepo).toBe(false);
  await first.result.current.detectGitRepo("/b");
  expect(detect).toHaveBeenCalledTimes(3);
});

it("retries a failed detection after all concurrent consumers have received the error", async () => {
  const detect = vi
    .fn()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ code: CodeResult.Success });
  vi.stubGlobal("gitAPI", { detect });
  await expect(
    Promise.all([detectGitRepo("/a"), detectGitRepo("/a")]),
  ).rejects.toThrow("unavailable");
  await expect(detectGitRepo("/a")).resolves.toMatchObject({
    code: CodeResult.Success,
  });
  expect(detect).toHaveBeenCalledTimes(2);
});
