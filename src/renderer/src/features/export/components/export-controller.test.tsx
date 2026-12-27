import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_TOAST_EVENT } from "@/lib/app-toast";
import { ExportController } from "./export-controller";

describe("ExportController", () => {
  beforeEach(() => {
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        exportFile: vi.fn(async () => ({
          directoryPath: "/Users/test/Downloads",
          filePaths: ["/Users/test/Downloads/daily.pdf"],
        })),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("notifies the user when any selected format fails", async () => {
    const toast = vi.fn();
    window.addEventListener(APP_TOAST_EVENT, toast, { once: true });
    vi.mocked(window.electronAPI.exportFile).mockRejectedValueOnce(
      new Error("UnknownVizError"),
    );
    render(<ExportController />);
    window.dispatchEvent(
      new CustomEvent("keep-notes:export-file", {
        detail: { filePath: "/notes/test.md" },
      }),
    );
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: {
            message: expect.stringContaining("导出未完成"),
            variant: "error",
          },
        }),
      ),
    );
  });

  it("runs export when the file tree dispatches an export request", async () => {
    const onExportSuccess = vi.fn();
    window.addEventListener("keep-notes:export-success", onExportSuccess);
    render(<ExportController />);

    window.dispatchEvent(
      new CustomEvent("keep-notes:export-file", {
        detail: { filePath: "/Users/test/notes/daily.md" },
      }),
    );

    await waitFor(() => {
      expect(window.electronAPI.exportFile).toHaveBeenCalledWith(
        "/Users/test/notes/daily.md",
      );
    });
    expect(onExportSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: {
          directoryPath: "/Users/test/Downloads",
          fileName: "daily.pdf",
        },
      }),
    );

    window.removeEventListener("keep-notes:export-success", onExportSuccess);
  });
});
