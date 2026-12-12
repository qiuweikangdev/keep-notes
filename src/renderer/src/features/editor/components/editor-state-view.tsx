import { AlertCircle, FileText } from "lucide-react";

interface EditorStateViewProps {
  status: "error" | "empty";
  fileName?: string;
  message?: string | null;
  onRetry?: () => void;
}

export function EditorStateView({
  status,
  fileName,
  message,
  onRetry,
}: EditorStateViewProps) {
  if (status === "error") {
    return (
      <div
        className="flex h-full min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain p-4"
        role="alert"
      >
        {/* 高度不足时自动外边距归零，首行和重试按钮都可滚动到。 */}
        <div className="m-auto w-full min-w-0 max-w-sm shrink-0 text-center [overflow-wrap:anywhere]">
          <AlertCircle
            aria-hidden="true"
            className="mx-auto mb-3 h-6 w-6 text-[var(--danger-color)]"
          />
          <p className="select-text text-sm font-medium text-[var(--text-primary)]">
            无法打开 {fileName}
          </p>
          <p className="mt-1 select-text whitespace-pre-wrap text-xs text-[var(--text-secondary)]">
            {message}
          </p>
          {onRetry ? (
            <button
              type="button"
              className="mt-4 rounded-md border border-[var(--border-color)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--button-hover-bg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-color)]"
              onClick={onRetry}
            >
              重试加载
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-y-auto p-4 text-center">
      <div className="m-auto shrink-0 [overflow-wrap:anywhere]">
        <FileText
          aria-hidden="true"
          className="mx-auto mb-3 h-7 w-7 text-[var(--text-muted)]"
        />
        <p className="text-sm text-[var(--text-secondary)]">没有打开的文件</p>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          从文件树选择 Markdown 文件开始编辑
        </p>
      </div>
    </div>
  );
}
