import { splitMarkdownHeader } from "../lib/markdown-source-lines";

export function MarkdownHeader({ source }: { source: string }) {
  const { header, unclosed } = splitMarkdownHeader(source);
  if (unclosed) {
    return (
      <p role="status" className="mx-8 mt-3 text-xs text-[var(--text-muted)]">
        YAML 文件头可能缺少结束分隔线，请在 Markdown 源码中检查。
      </p>
    );
  }
  if (header.length <= 1) return null;
  return (
    <details className="mx-8 mt-3 rounded-md border border-[var(--border-color)] px-3 py-2 text-xs text-[var(--text-muted)]">
      <summary className="cursor-pointer">
        YAML 文件头 · 在 Markdown 源码中编辑
      </summary>
      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[var(--text-primary)]">
        {header.trim()}
      </pre>
    </details>
  );
}
