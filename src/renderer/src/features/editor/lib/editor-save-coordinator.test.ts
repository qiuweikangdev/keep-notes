import { beforeEach, describe, expect, it, vi } from "vitest";

import { EditorSaveCoordinator } from "./editor-save-coordinator";

describe("EditorSaveCoordinator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("protects delayed writes during discard and resumes only failures or new edits", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const saves = new EditorSaveCoordinator({ delayMs: 800, write });
    const paths = ["ok.md", "failed.md", "changed.md"];
    for (const path of paths) saves.schedule(path, "old");
    const paused = await saves.pauseForDiscard(paths);
    expect(await saves.pauseForDiscard(["ok.md"])).toBeNull();
    saves.schedule("changed.md", "edited during discard");
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).not.toHaveBeenCalled();
    expect(paused?.hasNewerEdit("changed.md")).toBe(true);
    paused?.release(new Set(["ok.md", "changed.md"]));
    await vi.advanceTimersByTimeAsync(800);
    expect(write.mock.calls).toEqual([
      ["failed.md", "old"],
      ["changed.md", "edited during discard"],
    ]);
  });

  it("persists only the latest revision after the idle delay", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const coordinator = new EditorSaveCoordinator({ delayMs: 800, write });

    coordinator.schedule("a.md", "one");
    coordinator.schedule("a.md", "two");
    await vi.advanceTimersByTimeAsync(800);

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("a.md", "two");
  });

  it("keeps an active write until it finishes even when a floating editor saves the same text", async () => {
    let release!: () => void;
    const write = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const onCommitted = vi.fn();
    const onStateChange = vi.fn();
    const saves = new EditorSaveCoordinator({
      delayMs: 800,
      write,
      onCommitted,
      onStateChange,
    });
    saves.schedule("a.md", "正文");
    const pending = saves.flush("a.md");
    saves.acknowledgeLinkedSave("a.md", "正文");
    expect(saves.hasPending("a.md")).toBe(true);
    expect(onCommitted).toHaveBeenCalledWith("a.md", "正文", undefined, true);
    expect(onStateChange).toHaveBeenLastCalledWith("a.md", "saving");
    release();
    expect(await pending).toBe(true);
    expect(saves.hasPending("a.md")).toBe(false);
    expect(onStateChange).toHaveBeenLastCalledWith("a.md", "clean");
    expect(write).toHaveBeenCalledOnce();
  });

  it("does not cancel a newer queued revision or an edit paused for discard", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const saves = new EditorSaveCoordinator({ delayMs: 800, write });
    saves.schedule("a.md", "新版");
    saves.acknowledgeLinkedSave("a.md", "旧版");
    const pause = await saves.pauseForDiscard(["a.md"]);
    saves.acknowledgeLinkedSave("a.md", "新版");
    expect(saves.getPendingContent("a.md")).toBe("新版");
    pause?.release(new Set());
    await vi.advanceTimersByTimeAsync(800);
    expect(write).toHaveBeenCalledExactlyOnceWith("a.md", "新版");
  });

  it("flushes one path without clearing another", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const coordinator = new EditorSaveCoordinator({ delayMs: 800, write });

    coordinator.schedule("a.md", "a");
    coordinator.schedule("b.md", "b");
    await coordinator.flush("a.md");

    expect(write).toHaveBeenCalledWith("a.md", "a");
    expect(coordinator.hasPending("b.md")).toBe(true);
  });

  it("keeps a newer revision pending when an older write finishes later", async () => {
    let resolveFirstWrite: (() => void) | undefined;
    const firstWrite = new Promise<void>((resolve) => {
      resolveFirstWrite = resolve;
    });
    const write = vi
      .fn()
      .mockReturnValueOnce(firstWrite)
      .mockResolvedValue(undefined);
    const coordinator = new EditorSaveCoordinator({ delayMs: 800, write });

    coordinator.schedule("a.md", "one");
    const flushing = coordinator.flush("a.md");
    coordinator.schedule("a.md", "two");
    resolveFirstWrite?.();
    await flushing;

    expect(coordinator.hasPending("a.md")).toBe(true);
    await coordinator.flush("a.md");
    expect(write).toHaveBeenLastCalledWith("a.md", "two");
    expect(coordinator.hasPending("a.md")).toBe(false);
  });

  it("advances the base only after the first save completes, even after hiding the tab", async () => {
    let base: string | undefined = "before";
    let finish!: () => void;
    const write = vi
      .fn()
      .mockResolvedValue(undefined)
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
    const coordinator = new EditorSaveCoordinator({
      delayMs: 800,
      write,
      getBaseContent: () => base,
    });
    coordinator.schedule("a.md", "first");
    base = undefined;
    const first = coordinator.flush("a.md");
    coordinator.schedule("a.md", "second");
    expect(coordinator.getBaseContent("a.md")).toBe("before");
    finish();
    await first;
    await coordinator.flush("a.md");
    expect(write.mock.calls).toEqual([
      ["a.md", "first", "before"],
      ["a.md", "second", "first"],
    ]);
  });

  it("recognizes matching filesystem events during the recent-write window", async () => {
    const coordinator = new EditorSaveCoordinator({
      delayMs: 800,
      write: vi.fn().mockResolvedValue(undefined),
    });

    coordinator.schedule("a.md", "saved");
    await coordinator.flush("a.md");

    expect(coordinator.isOwnWrite("a.md", "saved")).toBe(true);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(coordinator.isOwnWrite("a.md", "saved")).toBe(false);
  });

  it("recognizes repeated filesystem events from the same recent write", async () => {
    const coordinator = new EditorSaveCoordinator({
      delayMs: 800,
      write: vi.fn().mockResolvedValue(undefined),
    });

    coordinator.schedule("a.md", "saved");
    await coordinator.flush("a.md");

    expect(coordinator.isOwnWrite("a.md", "saved")).toBe(true);
    expect(coordinator.isOwnWrite("a.md", "saved")).toBe(true);
  });

  it("releases expired snapshots without another read or write to those files", async () => {
    const coordinator = new EditorSaveCoordinator({
      delayMs: 800,
      write: vi.fn().mockResolvedValue(undefined),
    });
    for (let n = 0; n < 100; n++) coordinator.schedule(`${n}.md`, "text");
    await coordinator.flushAll();
    await vi.advanceTimersByTimeAsync(1500);
    coordinator.schedule("newer.md", "new text");
    await coordinator.flush("newer.md");

    // 直接检查存留数量，避免调用 isOwnWrite 触发惰性清理而掩盖泄漏。
    const snapshots = coordinator["ownWrites"];
    expect(snapshots.size).toBe(101);
    await vi.advanceTimersByTimeAsync(500);
    expect([...snapshots.keys()]).toEqual(["newer.md"]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(snapshots.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("limits burst retention and evicts the least recently written path", async () => {
    const coordinator = new EditorSaveCoordinator({
      delayMs: 800,
      write: vi.fn().mockResolvedValue(undefined),
    });
    for (let n = 0; n < 128; n++) coordinator.schedule(`${n}.md`, "text");
    await coordinator.flushAll();
    coordinator.schedule("0.md", "refreshed");
    coordinator.schedule("extra.md", "extra");
    await coordinator.flushAll();
    expect(coordinator.isOwnWrite("0.md", "refreshed")).toBe(true);
    expect(coordinator.isOwnWrite("1.md", "text")).toBe(false);
    expect(coordinator.isOwnWrite("extra.md", "extra")).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("marks a write before the filesystem event can arrive", async () => {
    let coordinator: EditorSaveCoordinator;
    const observedOwnWrites: boolean[] = [];
    const write = vi.fn(async (path: string, content: string) => {
      observedOwnWrites.push(coordinator.isOwnWrite(path, content));
    });
    coordinator = new EditorSaveCoordinator({ delayMs: 800, write });

    coordinator.schedule("a.md", "saved");
    const succeeded = await coordinator.flush("a.md");

    expect(succeeded).toBe(true);
    expect(observedOwnWrites).toEqual([true]);
    expect(write).toHaveBeenCalledWith("a.md", "saved");
  });

  it("recognizes multiple recent writes when filesystem events arrive out of order", async () => {
    const coordinator = new EditorSaveCoordinator({
      delayMs: 800,
      write: vi.fn().mockResolvedValue(undefined),
    });

    coordinator.schedule("a.md", "one");
    await coordinator.flush("a.md");
    coordinator.schedule("a.md", "two");
    await coordinator.flush("a.md");

    expect(coordinator.isOwnWrite("a.md", "one")).toBe(true);
    expect(coordinator.isOwnWrite("a.md", "two")).toBe(true);
  });
});
