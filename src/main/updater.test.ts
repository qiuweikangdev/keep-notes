import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  prepareAppReplacement,
  prepareMacUpdatePackage,
} from "./update-installer";
import { AppUpdateController } from "./updater";
import type { AppUpdateState } from "../shared/types";

vi.mock("electron", () => ({
  app: {
    getVersion: () => "2.0.0",
    isPackaged: true,
    getPath: () => "/Applications/Keep Notes.app/Contents/MacOS/Keep Notes",
  },
  shell: {
    openExternal: vi.fn(),
  },
}));

vi.mock("electron-updater", () => ({
  default: {
    autoUpdater: new EventEmitter(),
    CancellationToken: class {
      cancel(): void {}
    },
  },
}));

vi.mock("./update-installer", () => ({
  prepareMacUpdatePackage: vi.fn(),
  prepareAppReplacement: vi.fn(),
}));

class FakeUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  checkForUpdates = vi.fn();
  downloadUpdate = vi.fn();
  quitAndInstall = vi.fn();
}

describe("AppUpdateController", () => {
  let updater: FakeUpdater;
  const quit = vi.fn();
  const lifecycle = new EventEmitter();
  const replacement = { start: vi.fn(), cancel: vi.fn() };
  let cancel: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    updater = new FakeUpdater();
    lifecycle.removeAllListeners();
    quit.mockReset();
    replacement.start.mockReset();
    replacement.cancel.mockReset();
    vi.mocked(prepareAppReplacement).mockReset().mockReturnValue(replacement);
    cancel = vi.fn();
    vi.mocked(prepareMacUpdatePackage).mockReset();
    vi.mocked(prepareMacUpdatePackage).mockResolvedValue("/tmp/Keep Notes.app");
  });

  const createController = (platform: NodeJS.Platform = "darwin") =>
    new AppUpdateController({
      app: {
        getVersion: () => "2.0.0",
        isPackaged: true,
        getPath: (name) =>
          name === "temp"
            ? "/tmp"
            : "/Applications/Keep Notes.app/Contents/MacOS/Keep Notes",
        quit,
        once: lifecycle.once.bind(lifecycle),
        removeListener: lifecycle.removeListener.bind(lifecycle),
      },
      updater: updater as never,
      shell: {
        openExternal: vi.fn(),
      },
      createCancellationToken: () => ({ cancel }) as never,
      platform,
    });

  it("checks for updates and downloads a GitHub release with progress", async () => {
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("update-available", { version: "2.1.0" });
      return {
        isUpdateAvailable: true,
        updateInfo: { version: "2.1.0" },
      };
    });
    updater.downloadUpdate.mockReturnValue(new Promise(() => {}));
    const controller = createController();
    const states: AppUpdateState[] = [];
    controller.subscribe((state) => states.push(state));

    await controller.checkForUpdates();
    void controller.downloadUpdate();
    updater.emit("download-progress", {
      percent: 42,
      transferred: 42,
      total: 100,
      bytesPerSecond: 10,
    });

    expect(updater.autoDownload).toBe(false);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(states.map((state) => state.status)).toEqual(
      expect.arrayContaining(["checking", "available", "downloading"]),
    );
    expect(controller.getState()).toMatchObject({
      status: "downloading",
      version: "2.1.0",
      progress: {
        percent: 42,
      },
    });
  });

  it("cancels an in-progress update download", async () => {
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("update-available", { version: "2.1.0" });
      return {
        isUpdateAvailable: true,
        updateInfo: { version: "2.1.0" },
      };
    });
    updater.downloadUpdate.mockReturnValue(new Promise(() => {}));
    const controller = createController();

    await controller.checkForUpdates();
    void controller.downloadUpdate();
    const state = controller.cancelUpdate();

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({
      status: "canceled",
      version: "2.1.0",
    });
  });

  it("keeps the update for retry after a canceled save and installs once after all windows are ready", async () => {
    const controller = createController("win32");
    const prepare = vi.fn().mockRejectedValueOnce(new Error("已取消安装"));
    await controller.installUpdate(prepare);
    expect(prepare).not.toHaveBeenCalled();
    updater.emit("update-available", { version: "2.1.0" });
    updater.downloadUpdate.mockImplementation(async () => {
      updater.emit("update-downloaded", { version: "2.1.0" });
      return ["update.exe"];
    });
    await controller.downloadUpdate();
    await controller.installUpdate(prepare);
    expect(controller.getState()).toMatchObject({
      status: "downloaded",
      message: "已取消安装",
    });
    await controller.checkForUpdates();
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    let finish!: (release: () => void) => void;
    prepare.mockReturnValueOnce(
      new Promise<() => void>((resolve) => {
        finish = resolve;
      }),
    );
    const install = controller.installUpdate(prepare);
    await controller.installUpdate(prepare);
    expect(controller.getState().status).toBe("installing");
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    const release = vi.fn();
    finish(release);
    await install;
    expect(updater.quitAndInstall).toHaveBeenCalledExactlyOnceWith(false, true);
    expect(prepare).toHaveBeenCalledTimes(2);
    updater.emit("error", new Error("安装失败"));
    expect(release).toHaveBeenCalledOnce();
    expect(controller.getState().status).toBe("downloaded");
  });

  async function readyMacUpdate() {
    const controller = createController();
    updater.emit("update-available", { version: "2.1.0" });
    updater.downloadUpdate.mockImplementation(async () => {
      updater.emit("update-downloaded", { version: "2.1.0" });
      return ["/cache/update.zip"];
    });
    await controller.downloadUpdate();
    return controller;
  }

  it("waits for the current macOS package to be prepared before enabling installation", async () => {
    let finish!: (path: string) => void;
    vi.mocked(prepareMacUpdatePackage).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const controller = createController();
    const save = vi.fn();
    updater.emit("update-available", { version: "2.1.0" });
    updater.downloadUpdate.mockImplementation(async () => {
      updater.emit("update-downloaded", { version: "2.1.0" });
      expect(controller.getState().status).toBe("downloading");
      return ["/cache/update.zip"];
    });
    const downloading = controller.downloadUpdate();
    await vi.waitFor(() =>
      expect(controller.getState().status).toBe("preparing"),
    );
    await controller.installUpdate(save);
    await controller.checkForUpdates();
    await controller.downloadUpdate();
    updater.emit("download-progress", { percent: 100 });
    expect(controller.getState().status).toBe("preparing");
    expect(save).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).toHaveBeenCalledOnce();
    finish("/tmp/Current.app");
    expect((await downloading).status).toBe("downloaded");
  });

  it("ignores late package completion after cancellation and does not reuse it on failed preparation", async () => {
    let finish!: (path: string) => void;
    vi.mocked(prepareMacUpdatePackage)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockRejectedValueOnce(new Error("校验失败"));
    const controller = createController();
    updater.emit("update-available", { version: "2.1.0" });
    updater.downloadUpdate.mockResolvedValue(["/cache/update.zip"]);
    const previous = controller.downloadUpdate();
    await vi.waitFor(() =>
      expect(controller.getState().status).toBe("preparing"),
    );
    controller.cancelUpdate();
    updater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "2.2.0" },
    });
    await controller.checkForUpdates();
    await controller.downloadUpdate();
    finish("/tmp/Stale.app");
    await previous;
    updater.emit("update-downloaded", { version: "2.1.0" });
    expect(controller.getState()).toMatchObject({
      status: "error",
      version: "2.2.0",
      message: "校验失败",
    });
    await controller.installUpdate(vi.fn());
    expect(quit).not.toHaveBeenCalled();
    expect(prepareAppReplacement).not.toHaveBeenCalled();
  });

  it("requests one quit after saving and waits for final quit before replacing the app", async () => {
    const controller = await readyMacUpdate();
    const save = vi.fn().mockResolvedValue(vi.fn());
    await controller.installUpdate(save);
    await controller.installUpdate(save);
    expect(save).toHaveBeenCalledOnce();
    expect(prepareAppReplacement).toHaveBeenCalledAfter(save);
    expect(quit).toHaveBeenCalledOnce();
    expect(replacement.start).not.toHaveBeenCalled();
    lifecycle.emit("quit");
    lifecycle.emit("quit");
    expect(replacement.start).toHaveBeenCalledOnce();
  });

  it("keeps all editors open if preparation fails without scheduling an install on later quit", async () => {
    const controller = await readyMacUpdate();
    const release = vi.fn();
    vi.mocked(prepareAppReplacement).mockImplementationOnce(() => {
      throw new Error("应用目录不可写");
    });
    await controller.installUpdate(async () => release);
    expect(quit).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    expect(controller.getState()).toMatchObject({
      status: "downloaded",
      message: "应用目录不可写",
    });
    expect(lifecycle.listenerCount("quit")).toBe(0);
  });

  it("restores window protection and disarms the install when quitting stalls", async () => {
    vi.useFakeTimers();
    try {
      const controller = await readyMacUpdate();
      const release = vi.fn();
      await controller.installUpdate(async () => release);
      vi.advanceTimersByTime(10000);
      expect(controller.getState().status).toBe("downloaded");
      expect(release).toHaveBeenCalledOnce();
      expect(replacement.cancel).toHaveBeenCalledOnce();
      lifecycle.emit("quit");
      expect(replacement.start).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("prepares downloaded macOS zip updates before installation", async () => {
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("update-available", { version: "2.1.0" });
      return {
        isUpdateAvailable: true,
        updateInfo: { version: "2.1.0" },
      };
    });
    updater.downloadUpdate.mockResolvedValue([
      "/cache/keep-notes-2.1.0-arm64-mac.zip",
    ]);
    const controller = createController();

    await controller.checkForUpdates();
    await controller.downloadUpdate();

    expect(prepareMacUpdatePackage).toHaveBeenCalledWith({
      downloadedFiles: ["/cache/keep-notes-2.1.0-arm64-mac.zip"],
      tempRoot: "/tmp",
    });
  });
});
