export type RichPaneKey = `${string}:${string}`;

export interface RichPaneSelection {
  anchorBlockId: string;
  anchorOffset: number;
  headBlockId: string;
  headOffset: number;
}

export interface RichPaneViewState {
  scrollTop: number;
  topCodeLine: number | null;
  topCodeLineOffset: number;
  topBlockId: string | null;
  topBlockOffset: number;
  topBlockRatio: number | null;
  selection: RichPaneSelection | null;
  width: number;
}

export interface RichPaneScrollOwner {
  groupId: string;
  tabId: string;
  paneKey: RichPaneKey;
  path: string;
}

interface PendingPaneScroll {
  owner: RichPaneScrollOwner;
  scrollTop: number;
  timer: ReturnType<typeof setTimeout>;
  token: symbol;
}

const EMPTY_VIEW_STATE: RichPaneViewState = {
  scrollTop: 0,
  topCodeLine: null,
  topCodeLineOffset: 0,
  topBlockId: null,
  topBlockOffset: 0,
  topBlockRatio: null,
  selection: null,
  width: 0,
};

function cloneSelection(
  selection: RichPaneSelection | null,
): RichPaneSelection | null {
  return selection === null ? null : { ...selection };
}

export function toRichPaneKey(groupId: string, tabId: string): RichPaneKey {
  return `${groupId}:${tabId}`;
}

function tableBlockId(wrapper: HTMLElement): string | undefined {
  return (
    wrapper.closest<HTMLElement>(".bn-block-outer[data-id]")?.dataset.id ??
    wrapper.closest<HTMLElement>("[data-block-id]")?.dataset.blockId
  );
}

export class RichPaneViewStateRegistry {
  private readonly states = new Map<RichPaneKey, RichPaneViewState>();
  private readonly listeners = new Map<RichPaneKey, Set<() => void>>();
  private readonly scrolledSurfaces = new WeakSet<HTMLElement>();
  private readonly tableOffsets = new Map<
    RichPaneKey,
    Map<string, number | "end">
  >();

  // 横滚只属于当前窗格的这张表，不触发纵向锚点恢复或订阅者重绘。
  recordTableScroll(key: RichPaneKey, target: EventTarget | null): void {
    if (
      !(target instanceof HTMLElement) ||
      !target.classList.contains("tableWrapper")
    )
      return;
    const id = tableBlockId(target);
    if (!id) return;
    const left = target.scrollLeft;
    const surface = target.closest<HTMLElement>(
      ".editor-rich-scroll, .rich-virtual-preview__block",
    );
    if (surface) this.scrolledSurfaces.add(surface);
    const offsets = this.tableOffsets.get(key);
    if (left <= 0) {
      offsets?.delete(id);
      if (offsets?.size === 0) this.tableOffsets.delete(key);
      return;
    }
    // 预览和编辑表面的末端留白不同，滚到底时要随新容器保持贴右。
    const atEnd =
      target.scrollWidth > target.clientWidth &&
      left + target.clientWidth >= target.scrollWidth - 1;
    const offset = atEnd ? "end" : left;
    if (offsets) offsets.set(id, offset);
    else this.tableOffsets.set(key, new Map([[id, offset]]));
  }

  restoreTableScroll(key: RichPaneKey, container: HTMLElement): void {
    const offsets = this.tableOffsets.get(key);
    // 大文件可能含数百张未横滚的表格，不要在每次切换标签时遍历整份 DOM。
    if (!offsets && !this.scrolledSurfaces.delete(container)) return;
    if (offsets) this.scrolledSurfaces.add(container);
    // 可编辑表面会被多个窗格复用，新窗格没有记录时也要清除上一栏的横向偏移。
    for (const wrapper of container.querySelectorAll<HTMLElement>(
      ".tableWrapper",
    )) {
      const id = tableBlockId(wrapper);
      if (!id) continue;
      const offset = offsets?.get(id);
      wrapper.scrollLeft =
        offset === "end" ? wrapper.scrollWidth : (offset ?? 0);
    }
  }

  read(key: RichPaneKey): RichPaneViewState {
    const state = this.states.get(key) ?? EMPTY_VIEW_STATE;
    return { ...state, selection: cloneSelection(state.selection) };
  }

  patch(key: RichPaneKey, patch: Partial<RichPaneViewState>): void {
    // 在存储边界复制选区，避免调用方复用或修改输入对象时串改窗格状态。
    const nextState = { ...this.read(key), ...patch };
    this.states.set(key, {
      ...nextState,
      selection: cloneSelection(nextState.selection),
    });
    for (const listener of this.listeners.get(key) ?? []) listener();
  }

  subscribe(key: RichPaneKey, listener: () => void): () => void {
    const listeners = this.listeners.get(key) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(key);
    };
  }

  delete(key: RichPaneKey): void {
    this.states.delete(key);
    this.tableOffsets.delete(key);
    for (const listener of this.listeners.get(key) ?? []) listener();
  }

  clear(): void {
    this.states.clear();
    this.tableOffsets.clear();
    for (const listeners of this.listeners.values()) {
      for (const listener of listeners) listener();
    }
  }
}

function isSameScrollOwner(
  first: RichPaneScrollOwner,
  second: RichPaneScrollOwner,
): boolean {
  return (
    first.paneKey === second.paneKey &&
    first.groupId === second.groupId &&
    first.tabId === second.tabId &&
    first.path === second.path
  );
}

export class RichPaneScrollIdleWriter {
  private readonly states: RichPaneViewStateRegistry;
  private readonly persist: (
    owner: RichPaneScrollOwner,
    scrollTop: number,
  ) => void;
  private readonly delayMs: number;
  private readonly pending = new Map<RichPaneKey, PendingPaneScroll>();
  private destroyed = false;

  constructor(options: {
    states: RichPaneViewStateRegistry;
    persist: (owner: RichPaneScrollOwner, scrollTop: number) => void;
    delayMs?: number;
  }) {
    this.states = options.states;
    this.persist = options.persist;
    this.delayMs = Math.max(0, options.delayMs ?? 150);
  }

  record(
    owner: RichPaneScrollOwner,
    scrollTop: number,
    viewportAnchor?: Pick<
      RichPaneViewState,
      | "topBlockId"
      | "topBlockOffset"
      | "topBlockRatio"
      | "topCodeLine"
      | "topCodeLineOffset"
    >,
  ): void {
    if (this.destroyed) return;

    const normalizedScrollTop = Number.isFinite(scrollTop)
      ? Math.max(0, scrollTop)
      : 0;
    const retainedOwner = { ...owner };
    const previous = this.pending.get(owner.paneKey);
    if (previous) {
      if (!isSameScrollOwner(previous.owner, retainedOwner)) {
        // 同一 paneKey 被新文档复用前先提交旧 owner，旧定时器不能写入新绑定。
        this.flushEntry(previous);
      } else {
        clearTimeout(previous.timer);
      }
    }

    this.states.patch(owner.paneKey, {
      ...viewportAnchor,
      scrollTop: normalizedScrollTop,
    });
    const token = Symbol(owner.paneKey);
    const pending: PendingPaneScroll = {
      owner: retainedOwner,
      scrollTop: normalizedScrollTop,
      token,
      timer: setTimeout(() => {
        const current = this.pending.get(owner.paneKey);
        if (current?.token === token) this.flushEntry(current);
      }, this.delayMs),
    };
    this.pending.set(owner.paneKey, pending);
  }

  flushOwner(owner: RichPaneScrollOwner): void {
    const pending = this.pending.get(owner.paneKey);
    if (pending && isSameScrollOwner(pending.owner, owner)) {
      this.flushEntry(pending);
    }
  }

  flushInactive(activeOwner: RichPaneScrollOwner | null): void {
    for (const pending of this.pending.values()) {
      if (!activeOwner || !isSameScrollOwner(pending.owner, activeOwner)) {
        this.flushEntry(pending);
      }
    }
  }

  flushAll(): void {
    for (const pending of this.pending.values()) {
      this.flushEntry(pending);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.flushAll();
    this.destroyed = true;
  }

  private flushEntry(pending: PendingPaneScroll): void {
    if (this.pending.get(pending.owner.paneKey) !== pending) return;

    this.pending.delete(pending.owner.paneKey);
    clearTimeout(pending.timer);
    this.persist({ ...pending.owner }, pending.scrollTop);
  }
}

export const richPaneViewStateRegistry = new RichPaneViewStateRegistry();
