import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CodeResult, type GitAPI, type GitCommitDetail } from "@/types";
import { useGitHistory } from "./use-git-history";

afterEach(cleanup);

function commit(hash: string): GitCommitDetail {
  return {
    hash,
    shortHash: hash,
    subject: hash,
    body: "",
    date: "",
    authorEmail: "",
    authorName: "",
    committerEmail: "",
    committerName: "",
    parents: [],
    files: [],
  };
}

function renderHistory() {
  const getCommitHistory = vi
    .fn<GitAPI["getCommitHistory"]>()
    .mockResolvedValue({
      code: CodeResult.Success,
      data: [],
    });
  const getCommitDetail = vi.fn<GitAPI["getCommitDetail"]>();
  const initialProps = { root: "/notes", branch: "main", visible: false };
  const hook = renderHook(
    (props) => useGitHistory({ ...props, getCommitHistory, getCommitDetail }),
    { initialProps },
  );
  const show = (branch = "main", root = "/notes") =>
    hook.rerender({ root, branch, visible: true });
  return { ...hook, show, getCommitHistory, getCommitDetail };
}

it("waits for retry after a history failure and stops after an empty result", async () => {
  const { result, show, getCommitHistory } = renderHistory();
  getCommitHistory.mockResolvedValueOnce({
    code: CodeResult.Fail,
    message: "离线",
  });
  show();
  await waitFor(() => expect(result.current.history?.error).toBe("离线"));
  expect(getCommitHistory).toHaveBeenCalledOnce();
  await act(() => result.current.loadHistory());
  expect(result.current.history).toEqual({
    items: [],
    hasMore: false,
    loading: false,
  });
  show();
  expect(getCommitHistory).toHaveBeenCalledTimes(2);
});

it("preserves loaded commits when the next page fails and retries the same offset", async () => {
  const { result, show, getCommitHistory } = renderHistory();
  const items = ["a", "b", "c", "d", "e"].map(commit);
  getCommitHistory
    .mockResolvedValueOnce({ code: CodeResult.Success, data: items })
    .mockRejectedValueOnce(new Error("失败"));
  show();
  await waitFor(() => expect(result.current.history?.items).toEqual(items));
  await act(() => result.current.loadHistory());
  expect(result.current.history).toMatchObject({ items, error: "失败" });
  await act(() => result.current.loadHistory());
  expect(getCommitHistory.mock.calls.map((call) => call[1])).toEqual([0, 5, 5]);
});

it("drops a late page from the previous branch and refreshes after a reset", async () => {
  const { result, show, getCommitHistory } = renderHistory();
  let finish!: () => void;
  getCommitHistory.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ code: CodeResult.Success, data: [commit("old")] });
      }),
  );
  show();
  show("other");
  await waitFor(() => expect(result.current.history?.loading).toBe(false));
  await act(async () => {
    finish();
  });
  expect(result.current.history?.items).toEqual([]);
  act(() => result.current.resetHistory());
  await waitFor(() => expect(getCommitHistory).toHaveBeenCalledTimes(3));
});

it("only resolves details for the last selected commit, including after retry", async () => {
  const { result, show, getCommitDetail } = renderHistory();
  show();
  let finish!: () => void;
  getCommitDetail
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ code: CodeResult.Success, data: commit("A") });
        }),
    )
    .mockRejectedValueOnce(new Error("加载失败"))
    .mockResolvedValueOnce({ code: CodeResult.Success, data: commit("B") });
  act(() => {
    void result.current.selectCommit("A");
  });
  await act(() => result.current.selectCommit("B"));
  expect(result.current.selection?.error).toBe("加载失败");
  await act(() => result.current.selectCommit("B"));
  await act(async () => {
    finish();
  });
  expect(result.current.selection).toEqual({ hash: "B", detail: commit("B") });
  show("main", "/other");
  expect(result.current.selection).toBeNull();
});
