import type { ReactNode } from "react";

type WindowSurfaceProps = {
  children: ReactNode;
};

export function WindowSurface({ children }: WindowSurfaceProps) {
  const isWindows = window.electronAPI?.getPlatform?.() === "win32";

  return (
    <div
      className="window-surface-host"
      data-window-platform={isWindows ? "windows" : undefined}
    >
      {children}
    </div>
  );
}
