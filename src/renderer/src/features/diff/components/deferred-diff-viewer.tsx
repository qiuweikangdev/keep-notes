import { lazy, Suspense, type ComponentProps } from "react";

// 将差异计算和 Shiki 留到打开差异时，模块加载失败时仍允许关闭弹窗、继续编辑。
const Viewer = lazy<typeof import("./diff-viewer").DiffViewer>(() =>
  import("./diff-viewer")
    .then((module) => ({ default: module.DiffViewer }))
    .catch(() => ({
      default: () => (
        <div role="alert" className="p-3 text-sm">
          差异视图加载失败，请重启应用后重试。
        </div>
      ),
    })),
);

export function DiffViewer(props: ComponentProps<typeof Viewer>) {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]"
        >
          正在加载差异…
        </div>
      }
    >
      <Viewer {...props} />
    </Suspense>
  );
}
