import type { DocumentWriteResult } from "@shared/types";

export type EditorSaveState = "dirty" | "saving" | "clean" | "error";

export interface EditorSaveCoordinatorOptions {
  delayMs: number;
  getBaseContent?: (path: string) => string | undefined;
  write: (
    path: string,
    content: string,
    baseContent?: string,
  ) => Promise<DocumentWriteResult | void>;
  onCommitted?: (
    path: string,
    snapshot: string,
    result: DocumentWriteResult | void,
    latest: boolean,
  ) => void;
  onStateChange?: (path: string, state: EditorSaveState, error?: Error) => void;
}

interface PendingSave {
  baseContent?: string;
  content: string;
  revision: number;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: Promise<boolean> | null;
}

interface OwnWriteRecord {
  content: string;
  expiresAt: number;
}

const OWN_WRITE_TTL_MS = 2_000;
const MAX_OWN_WRITE_PATHS = 128;

export class EditorSaveCoordinator {
  private revision = 0;
  private readonly pending = new Map<string, PendingSave>();
  private readonly discarding = new Set<string>();
  private readonly ownWrites = new Map<string, OwnWriteRecord[]>();
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: EditorSaveCoordinatorOptions) {}

  schedule(path: string, content: string): number {
    const revision = ++this.revision;
    const current = this.pending.get(path);
    if (current?.timer) {
      clearTimeout(current.timer);
    }

    const pending: PendingSave = current ?? {
      // 切到其他文件后标签可能已释放，队列仍持有第一次输入所基于的内容。
      baseContent: this.options.getBaseContent?.(path),
      content,
      revision,
      timer: null,
      inFlight: null,
    };
    pending.content = content;
    pending.revision = revision;
    pending.timer = setTimeout(() => {
      pending.timer = null;
      void this.flush(path);
    }, this.options.delayMs);
    this.pending.set(path, pending);
    this.options.onStateChange?.(path, "dirty");
    return revision;
  }

  /** 浮窗已把同一版写入磁盘。再次打开浮窗时应使用这次确认的底稿。 */
  acknowledgeLinkedSave(path: string, content: string): void {
    const pending = this.pending.get(path);
    if (this.discarding.has(path) || (pending && pending.content !== content))
      return;

    // 只撤销尚未发出的重复写入。正在写盘的请求仍持有队列，等自己的回执再清理。
    if (pending && !pending.inFlight) this.cancel(path);
    this.options.onCommitted?.(path, content, undefined, true);
    if (!this.pending.has(path)) this.options.onStateChange?.(path, "clean");
  }

  getPendingPaths(): string[] {
    return [...this.pending.keys()];
  }

  hasPending(path: string): boolean {
    return this.pending.has(path);
  }

  getBaseContent(path: string) {
    return this.pending.get(path)?.baseContent;
  }

  getPendingContent(path: string): string | null {
    return this.pending.get(path)?.content ?? null;
  }

  async flush(path: string): Promise<boolean> {
    if (this.discarding.has(path)) return false;
    const pending = this.pending.get(path);
    if (!pending) {
      return true;
    }

    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }

    // 同一路径只允许一个写盘任务运行，显式 flush 会等待旧写入后继续保存新版本。
    if (pending.inFlight) {
      const succeeded = await pending.inFlight;
      if (!succeeded) {
        return false;
      }
      return this.pending.has(path) ? this.flush(path) : true;
    }

    const snapshot = {
      content: pending.content,
      revision: pending.revision,
    };
    this.options.onStateChange?.(path, "saving");

    const writePromise = this.persist(path, pending, snapshot);
    pending.inFlight = writePromise;
    return writePromise;
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.pending.keys()].map((path) => this.flush(path)));
  }

  cancel(path: string): void {
    const pending = this.pending.get(path);
    if (pending?.timer) {
      clearTimeout(pending.timer);
    }
    this.pending.delete(path);
  }

  // 放弃期间暂停自动保存，保留失败文件的草稿。等待期间的新版本由原写入队列继续接管。
  async pauseForDiscard(paths: string[]) {
    if (paths.some((path) => this.discarding.has(path))) return null;
    const versions = new Map<string, number | undefined>();
    const writes = paths.map((path) => {
      this.discarding.add(path);
      const pending = this.pending.get(path);
      versions.set(path, pending?.revision);
      if (pending?.timer) {
        clearTimeout(pending.timer);
        pending.timer = null;
      }
      return pending?.inFlight;
    });
    await Promise.all(writes);

    const hasNewerEdit = (path: string) => {
      const current = this.pending.get(path);
      return !!current && current.revision !== versions.get(path);
    };
    return {
      hasNewerEdit,
      release: (discarded: Set<string>) => {
        for (const path of paths) {
          this.discarding.delete(path);
          const pending = this.pending.get(path);
          if (discarded.has(path) && !hasNewerEdit(path)) this.cancel(path);
          else if (pending && !pending.timer)
            this.schedule(path, pending.content);
        }
      },
    };
  }

  isOwnWrite(path: string, content: string): boolean {
    const recentWrites = this.pruneExpiredOwnWrites(path);
    if (!recentWrites) {
      return false;
    }

    // fs.watch 可能为同一次写盘连续触发多个 change，窗口期内需保持幂等识别。
    return recentWrites.some((write) => write.content === content);
  }

  private async persist(
    path: string,
    pending: PendingSave,
    snapshot: { content: string; revision: number },
  ): Promise<boolean> {
    this.rememberOwnWrite(path, snapshot.content);

    try {
      const result =
        pending.baseContent === undefined
          ? await this.options.write(path, snapshot.content)
          : await this.options.write(
              path,
              snapshot.content,
              pending.baseContent,
            );
      if (result && result.content !== snapshot.content) {
        this.forgetOwnWrite(path, snapshot.content);
        this.rememberOwnWrite(path, result.content);
      }
      const current = this.pending.get(path);
      const latest =
        current === pending && current.revision === snapshot.revision;
      // 写入途中又有输入时，下一版从本次本地提交继续合并，不能把未接收的远端修改当作删除。
      if (
        current === pending &&
        current.baseContent !== undefined &&
        !result?.conflictPath
      )
        current.baseContent = snapshot.content;
      this.options.onCommitted?.(path, snapshot.content, result, latest);
      // 只有落盘版本仍是最新版本时才能清空，防止慢写入吞掉后续编辑。
      if (
        this.pending.get(path) === pending &&
        current === pending &&
        current.revision === snapshot.revision &&
        current.content === snapshot.content
      ) {
        this.pending.delete(path);
        this.options.onStateChange?.(path, "clean");
      } else if (current) {
        this.options.onStateChange?.(path, "dirty");
      }
      return true;
    } catch (error) {
      this.forgetOwnWrite(path, snapshot.content);
      const normalizedError =
        error instanceof Error ? error : new Error(String(error));
      this.options.onStateChange?.(path, "error", normalizedError);
      return false;
    } finally {
      const current = this.pending.get(path);
      if (current === pending) {
        current.inFlight = null;
      }
    }
  }

  private rememberOwnWrite(path: string, content: string): void {
    const recentWrites = this.pruneExpiredOwnWrites(path) ?? [];
    recentWrites.push({
      content,
      expiresAt: Date.now() + OWN_WRITE_TTL_MS,
    });
    // 写入前登记，避免文件系统事件先于 IPC 写入结果返回。
    if (recentWrites.length > 8) {
      recentWrites.splice(0, recentWrites.length - 8);
    }
    // 按最近写入顺序保留路径，限制短时间内批量保存造成的全文快照堆积。
    this.ownWrites.delete(path);
    this.ownWrites.set(path, recentWrites);
    if (this.ownWrites.size > MAX_OWN_WRITE_PATHS) {
      const oldest = this.ownWrites.keys().next();
      if (!oldest.done) this.ownWrites.delete(oldest.value);
    }
    if (!this.expiryTimer) this.scheduleExpiry(OWN_WRITE_TTL_MS);
  }

  private scheduleExpiry(delayMs: number): void {
    // 全部路径共用一个定时器，已关闭的文件也能释放快照。下一轮只等到最早的过期时间。
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null;
      let next = Infinity;
      for (const path of this.ownWrites.keys()) {
        const active = this.pruneExpiredOwnWrites(path);
        if (active) next = Math.min(next, active[0].expiresAt);
      }
      if (Number.isFinite(next))
        this.scheduleExpiry(Math.max(0, next - Date.now()));
    }, delayMs);
  }

  private forgetOwnWrite(path: string, content: string): void {
    const recentWrites = this.ownWrites.get(path);
    const matchingIndex =
      recentWrites?.findLastIndex((write) => write.content === content) ?? -1;
    if (!recentWrites || matchingIndex === -1) return;

    recentWrites.splice(matchingIndex, 1);
    if (recentWrites.length === 0) {
      this.ownWrites.delete(path);
    }
  }

  private pruneExpiredOwnWrites(path: string): OwnWriteRecord[] | null {
    const recentWrites = this.ownWrites.get(path);
    if (!recentWrites) return null;

    const now = Date.now();
    const activeWrites = recentWrites.filter((write) => write.expiresAt > now);
    if (activeWrites.length === 0) {
      this.ownWrites.delete(path);
      return null;
    }
    if (activeWrites.length !== recentWrites.length) {
      this.ownWrites.set(path, activeWrites);
    }
    return activeWrites;
  }
}
