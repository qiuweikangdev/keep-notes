import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CodeResult, type GitAPI, type GitStatus } from "@/types";
import { notifyGitStatusChange } from "./git-status-change";
import { useGitStatus } from "./use-git-status";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function success(current: string) {
  const data: GitStatus = {
    current,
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
  };
  return { code: CodeResult.Success, data };
}

function setup() {
  const read = vi
    .fn<GitAPI["getStatus"]>()
    .mockResolvedValue(success("latest"));
  const hook = renderHook((root: string) => useGitStatus(root, read), {
    initialProps: "/a",
  });
  return { ...hook, read };
}

it("debounces matching notifications and lets explicit refresh consume a pending timer", async () => {
  vi.useFakeTimers();
  const { read, result } = setup();
  const refresh = result.current.refreshGitStatus;
  expect(read).not.toHaveBeenCalled();
  notifyGitStatusChange("/b");
  await vi.advanceTimersByTimeAsync(200);
  expect(read).not.toHaveBeenCalled();
  notifyGitStatusChange("/a");
  await vi.advanceTimersByTimeAsync(120);
  notifyGitStatusChange("/a");
  await vi.advanceTimersByTimeAsync(199);
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(read).toHaveBeenCalledOnce();
  notifyGitStatusChange("/a");
  await act(() => refresh("/a"));
  await vi.advanceTimersByTimeAsync(200);
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.refreshGitStatus).toBe(refresh);
});

it("ignores stale reads and coalesces a burst into one trailing request", async () => {
  const { read, result } = setup();
  let first!: () => void;
  let second!: () => void;
  read
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = () => resolve(success("stale"));
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          second = () => resolve(success("latest"));
        }),
    );
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.refreshGitStatus("/a");
    notifyGitStatusChange("/a");
    notifyGitStatusChange("/a");
    void result.current.refreshGitStatus("/a");
  });
  expect(read).toHaveBeenCalledOnce();
  await act(async () => {
    first();
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.statusRefreshing).toBe(true);
  expect(result.current.gitStatus).toBeNull();
  await act(async () => {
    second();
    await pending;
  });
  expect(result.current.gitStatus?.current).toBe("latest");
  expect(result.current.statusRefreshing).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
});

it("invalidates pending timers and responses across a root switch and reopening", async () => {
  vi.useFakeTimers();
  const { read, result, rerender } = setup();
  const refresh = result.current.refreshGitStatus;
  let finish!: () => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(success("old"));
      }),
  );
  act(() => {
    void refresh("/a");
  });
  rerender("/b");
  await act(() => refresh("/a"));
  notifyGitStatusChange("/b");
  rerender("");
  rerender("/a");
  expect(result.current.gitStatus).toBeNull();
  expect(result.current.statusRefreshing).toBe(false);
  await act(() => refresh("/a"));
  await act(async () => {
    finish();
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(result.current.gitStatus?.current).toBe("latest");
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.refreshGitStatus).toBe(refresh);
});

it("keeps the previous list on both kinds of failure until a successful retry", async () => {
  const { read, result } = setup();
  const refresh = () => result.current.refreshGitStatus("/a");
  await act(refresh);
  const previous = result.current.gitStatus;
  read
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({ code: CodeResult.Fail });
  for (let i = 0; i < 2; i++) {
    await act(refresh);
    expect(result.current.gitStatus).toBe(previous);
    expect(result.current.statusFailed).toBe(true);
    expect(result.current.statusRefreshing).toBe(false);
  }
  await act(refresh);
  expect(result.current.statusFailed).toBe(false);
});
