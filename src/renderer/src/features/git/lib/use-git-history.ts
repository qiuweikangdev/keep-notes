import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  CodeResult,
  type GitAPI,
  type GitCommitLogItem,
  type GitCommitDetail,
} from "@/types";

const HISTORY_PAGE_SIZE = 5;

interface HistoryState {
  items: GitCommitLogItem[];
  hasMore: boolean;
  loading: boolean;
  error?: string;
}

interface CommitSelection {
  hash: string;
  detail?: GitCommitDetail;
  error?: string;
}

export function useGitHistory({
  root,
  branch,
  visible,
  getCommitHistory,
  getCommitDetail,
}: Pick<GitAPI, "getCommitHistory" | "getCommitDetail"> & {
  root: string;
  branch: string;
  visible: boolean;
}) {
  // null 只表示未加载，成功的空列表和失败结果都需等待用户主动操作。
  const [history, setHistory] = useState<HistoryState | null>(null);
  const [selection, setSelection] = useState<CommitSelection | null>(null);
  const pageRequest = useRef(0);
  const detailRequest = useRef(0);

  const clearSelection = useCallback(() => {
    detailRequest.current++;
    setSelection(null);
  }, []);
  const resetHistory = useCallback(() => {
    pageRequest.current++;
    setHistory(null);
    clearSelection();
  }, [clearSelection]);

  useLayoutEffect(() => {
    // 切换目录、分支或关闭面板后，旧分页和详情响应不能写入新会话。
    resetHistory();
    return () => {
      pageRequest.current++;
      detailRequest.current++;
    };
  }, [root, branch, resetHistory]);

  const loadHistory = useCallback(async () => {
    if (!root || history?.loading) return;
    const id = ++pageRequest.current;
    const items = history?.items ?? [];
    setHistory({ items, loading: true, hasMore: true });
    try {
      const result = await getCommitHistory(
        root,
        items.length,
        HISTORY_PAGE_SIZE,
      );
      if (id !== pageRequest.current) return;
      if (result.code !== CodeResult.Success || !result.data)
        throw new Error(result.message || "加载 Git 历史失败");
      setHistory({
        items: [...items, ...result.data],
        hasMore: result.data.length === HISTORY_PAGE_SIZE,
        loading: false,
      });
    } catch (error) {
      if (id !== pageRequest.current) return;
      setHistory({
        items,
        loading: false,
        hasMore: false,
        error: (error instanceof Error && error.message) || "加载 Git 历史失败",
      });
    }
  }, [root, history, getCommitHistory]);

  useEffect(() => {
    if (visible && !history) void loadHistory();
  }, [visible, history, loadHistory]);

  const selectCommit = async (hash: string) => {
    if (!root || (selection?.hash === hash && !selection.error)) return;
    const id = ++detailRequest.current;
    setSelection({ hash });
    try {
      const result = await getCommitDetail(root, hash);
      if (id !== detailRequest.current) return;
      if (result.code !== CodeResult.Success || !result.data)
        throw new Error(result.message || "加载提交详情失败");
      setSelection({ hash, detail: result.data });
    } catch (error) {
      if (id !== detailRequest.current) return;
      setSelection({
        hash,
        error: (error instanceof Error && error.message) || "加载提交详情失败",
      });
    }
  };

  return {
    history,
    selection,
    loadHistory,
    selectCommit,
    clearSelection,
    resetHistory,
  };
}
