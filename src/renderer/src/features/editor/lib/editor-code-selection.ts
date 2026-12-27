import { EditorState, Prec, type Extension } from "@codemirror/state";
import { drawSelection, EditorView } from "@codemirror/view";

// CodeMirror 的 :focus ::selection 会在任意父编辑器获焦时使全部后代样式失效。
// 保留绘制层和配置，仅将嵌套控件的原生选区限定到控件本身。
function createCodeSelection(cursorBlinkRate?: number): Extension {
  const selection = drawSelection({ cursorBlinkRate });
  if (!Array.isArray(selection)) return selection;

  // 只在模块初始化时检查公开的样式 facet，不依赖扩展顺序或生成的类名。
  return selection.map((part: Extension) => {
    const styles = EditorState.create({ extensions: [part] }).facet(
      EditorView.styleModule,
    );
    if (
      !styles.some((style) =>
        style.getRules().includes(".cm-content :focus ::selection"),
      )
    ) {
      return part;
    }

    return Prec.highest(
      EditorView.theme({
        ".cm-content, .cm-line": { caretColor: "transparent !important" },
        ".cm-line::selection, .cm-line ::selection": {
          backgroundColor: "transparent !important",
        },
        ".cm-content :focus": { caretColor: "initial !important" },
        ".cm-content :focus::selection": {
          backgroundColor: "Highlight !important",
        },
      }),
    );
  });
}

export const steadyCodeSelection = createCodeSelection(0);
export const blinkingCodeSelection = createCodeSelection();
