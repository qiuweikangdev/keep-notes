import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { EditorStateView } from "./editor-state-view";

describe("EditorStateView", () => {
  it("renders a retry action for read errors", async () => {
    const retry = vi.fn();
    const fileName = "long-file-name-".repeat(20) + ".md";
    const message = "Access denied\n/path/" + fileName;
    render(
      <EditorStateView
        status="error"
        fileName={fileName}
        message={message}
        onRetry={retry}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("overflow-y-auto");
    expect(alert.firstElementChild).toHaveClass(
      "m-auto",
      "[overflow-wrap:anywhere]",
    );
    expect(screen.getByText(/Access denied/)).toHaveClass(
      "select-text",
      "whitespace-pre-wrap",
    );
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole("button", { name: "重试加载" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
