import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Tooltip } from "@/components/ui/tooltip";
import { DragResizeProvider } from "@/components/drag-resize-provider";
import { WindowSurface } from "./app/window-surface";
import { QuickEditorWindow } from "@/features/editor/components/quick-editor-window";
import "./styles/globals.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Tooltip.Provider delayDuration={300}>
      <DragResizeProvider>
        <WindowSurface>
          <QuickEditorWindow />
        </WindowSurface>
      </DragResizeProvider>
    </Tooltip.Provider>
  </StrictMode>,
);
