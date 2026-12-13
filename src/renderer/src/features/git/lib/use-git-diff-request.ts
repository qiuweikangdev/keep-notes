import { useCallback, useLayoutEffect, useRef } from "react";
import { useDiffStore } from "@/store/diff.store";

export function useGitDiffRequest(
  root: string,
  branch: string,
  tab: string,
  hash: string,
) {
  const revision = useRef(0);
  useLayoutEffect(() => {
    return () => {
      revision.current++;
    };
  }, [root, branch, tab, hash]);

  return useCallback(() => {
    const request = ++revision.current;
    // 弹窗由多个入口共用，关闭后重开同一文件也必须视作另一次比较。
    const snapshot = useDiffStore.getState();
    return () =>
      revision.current === request && useDiffStore.getState() === snapshot;
  }, []);
}
