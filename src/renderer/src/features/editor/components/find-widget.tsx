import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  List,
  Replace,
  ReplaceAll,
  X,
} from "lucide-react";

import { Tooltip } from "@/components/ui/tooltip";
import { createTextMatcher, type FindTextOptions } from "../lib/find-in-file";
import "./find-widget.css";

interface FindWidgetProps {
  isOpen: boolean;
  focusRequestKey: number;
  isReplaceOpen: boolean;
  query: string;
  replacement: string;
  activeIndex: number;
  matchCount: number;
  options: FindTextOptions;
  portalAnchor?: HTMLElement | null;
  onQueryChange: (value: string) => void;
  onReplacementChange: (value: string) => void;
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
  onToggleReplace: () => void;
  onOptionsChange: (options: FindTextOptions) => void;
  onReplaceCurrent: () => void;
  onReplaceAll: () => void;
  canSelectAllMatches?: boolean;
  onSelectAllMatches: () => void;
  onUndoReplace: () => void;
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  children: ReactNode;
  isPressed?: boolean;
}

interface FindWidgetPosition {
  top: number;
  right: number;
  maxWidth: number;
  maxHeight: number;
}

function getFindWidgetPosition(anchor: HTMLElement): FindWidgetPosition {
  const bounds = anchor.getBoundingClientRect();
  return {
    top: bounds.top + 8,
    right: Math.max(8, window.innerWidth - bounds.right + 8),
    maxWidth: Math.max(0, bounds.width - 16),
    maxHeight: Math.max(
      0,
      Math.min(window.innerHeight, bounds.bottom) -
        Math.max(0, bounds.top) -
        16,
    ),
  };
}

function IconButton({
  label,
  children,
  className = "",
  isPressed,
  ...props
}: IconButtonProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={isPressed}
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] enabled:hover:bg-[var(--button-hover-bg)] enabled:hover:text-[var(--text-primary)] focus-visible:z-[61] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent-color)] disabled:opacity-40 ${isPressed ? "bg-[var(--button-active-bg)] text-[var(--text-primary)]" : ""} ${className}`}
          {...props}
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className="z-50 rounded-md bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md border"
          side="bottom"
          sideOffset={5}
          style={{ borderColor: "var(--border-color)" }}
        >
          {label}
          <Tooltip.Arrow className="fill-popover" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function ToggleReplaceButton({
  isReplaceOpen,
  onToggleReplace,
}: {
  isReplaceOpen: boolean;
  onToggleReplace: () => void;
}) {
  const label = isReplaceOpen ? "收起替换" : "展开替换";
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-expanded={isReplaceOpen}
          className="flex w-7 shrink-0 items-center justify-center rounded-l-md border-r border-[var(--border-color)] text-[var(--text-muted)] hover:bg-[var(--button-hover-bg)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-color)]"
          onClick={onToggleReplace}
        >
          {isReplaceOpen ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className="z-50 rounded-md bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md border"
          side="bottom"
          sideOffset={5}
          style={{ borderColor: "var(--border-color)" }}
        >
          {label}
          <Tooltip.Arrow className="fill-popover" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function FindWidget({
  isOpen,
  focusRequestKey,
  isReplaceOpen,
  query,
  replacement,
  activeIndex,
  matchCount,
  options,
  portalAnchor,
  onQueryChange,
  onReplacementChange,
  onStep,
  onClose,
  onToggleReplace,
  onOptionsChange,
  onReplaceCurrent,
  onReplaceAll,
  canSelectAllMatches = true,
  onSelectAllMatches,
  onUndoReplace,
}: FindWidgetProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const statusId = useId();
  const editingField = useRef(false);
  const [portalPosition, setPortalPosition] =
    useState<FindWidgetPosition | null>(null);

  useEffect(() => {
    if (!isOpen) {
      // 关闭时原生输入框随之卸载，重开后不再保留上次输入的撤销状态。
      editingField.current = false;
      return;
    }
    const focusInput = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    // 已可见的搜索框同步取焦，避免延迟一帧把正在编辑正文的焦点抢走。
    focusInput();
    if (inputRef.current === document.activeElement) return;
    const frame = requestAnimationFrame(focusInput);
    return () => cancelAnimationFrame(frame);
  }, [focusRequestKey, isOpen]);

  useLayoutEffect(() => {
    if (!isOpen || !portalAnchor) return;

    // 主窗口通过 Portal 脱离透明父层后，持续同步所属编辑器面板的视口位置。
    const updatePosition = () => {
      setPortalPosition(getFindWidgetPosition(portalAnchor));
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);

    if (typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", updatePosition);
    }

    const resizeObserver = new ResizeObserver(updatePosition);
    resizeObserver.observe(portalAnchor);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", updatePosition);
    };
  }, [isOpen, portalAnchor]);

  if (!isOpen) return null;

  // 正则语法错误与没有匹配项分开反馈，避免沿用上一轮高亮的命中数。
  const invalidPattern = Boolean(
    query && options.useRegex && !createTextMatcher(query, options),
  );
  const hasMatches = !invalidPattern && matchCount > 0;
  const resultText = invalidPattern
    ? "正则无效"
    : query
      ? matchCount > 0
        ? `${activeIndex + 1}/${matchCount}`
        : "无结果"
      : "";

  const updateOption = (key: keyof FindTextOptions) => {
    onOptionsChange({ ...options, [key]: !options[key] });
  };

  const replace = (all: boolean) => {
    if (!hasMatches) return;
    editingField.current = false;
    if (all) onReplaceAll();
    else onReplaceCurrent();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (hasMatches) onStep(event.shiftKey ? -1 : 1);
    }
  };

  const handleWidgetKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    // 组合输入期间回车和 Esc 归输入法，普通 Esc 可从任意搜索控件退出。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    // 刚编辑过查找或替换词时，撤销应交给输入框，避免意外回退上一次正文替换。
    if (editingField.current && event.target instanceof HTMLInputElement)
      return;
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "z" &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      onUndoReplace();
    }
  };

  const portalStyle: CSSProperties | undefined = portalAnchor
    ? portalPosition
      ? {
          top: portalPosition.top,
          right: portalPosition.right,
          maxWidth: portalPosition.maxWidth,
          maxHeight: portalPosition.maxHeight,
        }
      : { visibility: "hidden" }
    : undefined;

  const widget = (
    <Tooltip.Provider delayDuration={200}>
      <div
        data-editor-find-ignore
        role="search"
        aria-label="文件内搜索与替换"
        className={`editor-find-widget ${portalAnchor ? "fixed" : "absolute right-2 top-2"} z-50 flex w-[492px] max-w-[calc(100%-16px)] max-h-[calc(100%-16px)] overflow-y-auto overscroll-contain rounded-md border border-[var(--border-color)] bg-[var(--bg-secondary)] shadow-xl`}
        style={portalStyle}
        onKeyDown={handleWidgetKeyDown}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <ToggleReplaceButton
          isReplaceOpen={isReplaceOpen}
          onToggleReplace={onToggleReplace}
        />

        <div className="min-w-0 flex-1 py-1">
          <div className="editor-find-row flex min-h-7 items-center gap-1 px-1">
            <input
              ref={inputRef}
              value={query}
              placeholder="查找"
              aria-label="查找"
              aria-invalid={invalidPattern}
              aria-describedby={statusId}
              autoComplete="off"
              spellCheck={false}
              className="h-6 min-w-0 flex-1 rounded border border-[var(--border-color)] bg-[var(--bg-primary)] px-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-color)]"
              onChange={(event) => {
                editingField.current = true;
                onQueryChange(event.target.value);
              }}
              onKeyDown={handleSearchKeyDown}
            />
            <div className="flex items-center rounded bg-[var(--bg-primary)] text-[var(--text-secondary)]">
              <IconButton
                label="区分大小写"
                isPressed={Boolean(options.matchCase)}
                onClick={() => updateOption("matchCase")}
              >
                Aa
              </IconButton>
              <IconButton
                label="全字匹配"
                isPressed={Boolean(options.wholeWord)}
                onClick={() => updateOption("wholeWord")}
              >
                ab
              </IconButton>
              <IconButton
                label="使用正则表达式"
                isPressed={Boolean(options.useRegex)}
                onClick={() => updateOption("useRegex")}
              >
                .*
              </IconButton>
            </div>
            <span
              id={statusId}
              role="status"
              aria-live="polite"
              className={`min-w-11 shrink-0 whitespace-nowrap text-center text-xs tabular-nums ${invalidPattern ? "text-[var(--danger-color)]" : "text-[var(--text-secondary)]"}`}
            >
              {resultText}
            </span>
            <IconButton
              label="上一个匹配"
              disabled={!hasMatches}
              onClick={() => onStep(-1)}
            >
              ↑
            </IconButton>
            <IconButton
              label="下一个匹配"
              disabled={!hasMatches}
              onClick={() => onStep(1)}
            >
              ↓
            </IconButton>
            <IconButton
              label="全选匹配"
              title={
                !canSelectAllMatches && matchCount > 1
                  ? "无法选中多个分散的区域，可使用替换全部匹配"
                  : undefined
              }
              disabled={!canSelectAllMatches || !hasMatches}
              onClick={onSelectAllMatches}
            >
              <List className="h-4 w-4" />
            </IconButton>
            <IconButton
              className="editor-find-close"
              label="关闭搜索"
              onClick={onClose}
            >
              <X className="h-4 w-4" />
            </IconButton>
          </div>

          {isReplaceOpen ? (
            <div className="editor-replace-row mt-1 flex min-h-7 items-center gap-1 px-1">
              <input
                value={replacement}
                placeholder="替换"
                aria-label="替换"
                autoComplete="off"
                spellCheck={false}
                className="h-6 min-w-0 flex-1 rounded border border-transparent bg-[var(--bg-primary)] px-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-color)]"
                onChange={(event) => {
                  editingField.current = true;
                  onReplacementChange(event.target.value);
                }}
              />
              <div className="flex shrink-0 items-center gap-1">
                <IconButton
                  label="替换当前匹配"
                  disabled={!hasMatches}
                  onClick={() => replace(false)}
                >
                  <Replace className="h-4 w-4" />
                </IconButton>
                <IconButton
                  label="替换全部匹配"
                  disabled={!hasMatches}
                  onClick={() => replace(true)}
                >
                  <ReplaceAll className="h-4 w-4" />
                </IconButton>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </Tooltip.Provider>
  );

  return portalAnchor ? createPortal(widget, document.body) : widget;
}
