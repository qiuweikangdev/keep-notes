import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { CodeResult, type GitAPI, type GitStatus } from "@/types";
import {
  GIT_STATUS_CHANGE_EVENT,
  isGitStatusChangeDetail,
} from "./git-status-change";

interface StatusSession {
  root: string;
  timer: number | null;
  reading: Promise<void> | null;
  changed: boolean;
}

export function useGitStatus(root: string, read: GitAPI["getStatus"]) {
  const sessionRef = useRef<StatusSession | null>(null);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [statusRefreshing, setStatusRefreshing] = useState(false);
  const [statusFailed, setStatusFailed] = useState(false);

  const refreshGitStatus = useCallback(
    async (dir: string): Promise<void> => {
      const session = sessionRef.current;
      if (!session || session.root !== dir) return;
      if (session.timer !== null) {
        window.clearTimeout(session.timer);
        session.timer = null;
      }
      if (session.reading) {
        session.changed = true;
        return session.reading;
      }

      setStatusRefreshing(true);
      const readStatus = async () => {
        try {
          const result = await read(dir);
          if (result.code === CodeResult.Success) return result.data;
        } catch {
          // 失败保留上次成功的列表，不输出仓库路径或原始 Git 错误。
        }
        return undefined;
      };
      const load = async () => {
        do {
          session.changed = false;
          const status = await readStatus();
          if (sessionRef.current !== session) return;
          // 读取期间的变更只追加一次读取，过期结果不参与渲染。
          if (session.changed) continue;
          if (status) setGitStatus(status);
          setStatusFailed(!status);
        } while (session.changed);
        session.reading = null;
        setStatusRefreshing(false);
      };
      session.reading = load();
      return session.reading;
    },
    [read],
  );

  useLayoutEffect(() => {
    setGitStatus(null);
    setStatusRefreshing(false);
    setStatusFailed(false);
    if (!root) return;
    // 重开同一仓库也建立新会话，避免上次关闭前的响应覆盖当前状态。
    const session: StatusSession = {
      root,
      timer: null,
      reading: null,
      changed: false,
    };
    sessionRef.current = session;
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isGitStatusChangeDetail(detail) || detail.repositoryRoot !== root)
        return;
      if (session.reading) {
        session.changed = true;
        return;
      }
      if (session.timer !== null) window.clearTimeout(session.timer);
      session.timer = window.setTimeout(() => {
        session.timer = null;
        void refreshGitStatus(root);
      }, 200);
    };
    window.addEventListener(GIT_STATUS_CHANGE_EVENT, onChange);
    return () => {
      sessionRef.current = null;
      if (session.timer !== null) window.clearTimeout(session.timer);
      window.removeEventListener(GIT_STATUS_CHANGE_EVENT, onChange);
    };
  }, [root, refreshGitStatus]);

  return { gitStatus, refreshGitStatus, statusRefreshing, statusFailed };
}
