import { useEffect, useState, type ComponentProps } from "react";

type ViewerModule = typeof import("./diff-viewer");
let loaded: ViewerModule | undefined;
let pending: Promise<ViewerModule> | undefined;

export function DiffViewer(props: ComponentProps<ViewerModule["DiffViewer"]>) {
  const [viewer, setViewer] = useState(loaded);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (viewer || failed) return;
    let active = true;
    // 本地模块就绪后立即呈现最新文件，避免 Suspense 延迟替换加载提示。
    pending ??= import("./diff-viewer");
    void pending.then(
      (module) => {
        loaded = module;
        if (active) setViewer(module);
      },
      () => {
        pending = undefined;
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [viewer, failed]);

  if (viewer) return <viewer.DiffViewer {...props} />;
  if (failed)
    return (
      <div role="alert" className="p-3 text-sm">
        差异视图加载失败，请重启应用后重试。
      </div>
    );
  return (
    <div
      role="status"
      className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]"
    >
      正在加载差异…
    </div>
  );
}
