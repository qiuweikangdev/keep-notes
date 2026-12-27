import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiffViewer } from "./deferred-diff-viewer";

const gate = vi.hoisted(() => {
  let resolve!: () => void;
  const ready = new Promise<void>((done) => {
    resolve = done;
  });
  return { ready, resolve };
});

vi.mock("./diff-viewer", async () => {
  await gate.ready;
  return {
    DiffViewer: ({ newContent }: { newContent: string }) => <p>{newContent}</p>,
  };
});

describe("deferred diff viewer", () => {
  afterEach(cleanup);

  it("shows the latest file when loaded and reuses the ready viewer on reopen", async () => {
    const first = render(<DiffViewer oldContent="" newContent="closed" />);
    expect(first.getByRole("status")).toBeInTheDocument();
    first.unmount();
    const next = render(<DiffViewer oldContent="" newContent="previous" />);
    next.rerender(<DiffViewer oldContent="" newContent="latest" />);
    gate.resolve();
    expect(await next.findByText("latest")).toBeInTheDocument();
    expect(next.queryByText("previous")).toBeNull();
    expect(next.queryByRole("status")).toBeNull();
    next.unmount();

    const reopened = render(<DiffViewer oldContent="" newContent="reopened" />);
    expect(reopened.getByText("reopened")).toBeInTheDocument();
  });

  it("keeps the dialog usable when a local bundle cannot be read", async () => {
    vi.resetModules();
    vi.doMock("./diff-viewer", () => {
      throw new Error("Missing viewer bundle");
    });
    try {
      const { DiffViewer: BrokenViewer } =
        await import("./deferred-diff-viewer");
      const view = render(
        <BrokenViewer oldContent="" newContent="unavailable" />,
      );
      expect(await view.findByRole("alert")).toHaveTextContent(
        "差异视图加载失败",
      );
      expect(view.queryByRole("status")).toBeNull();
    } finally {
      vi.doUnmock("./diff-viewer");
    }
  });
});
