import { createInlineContentSpec } from "@blocknote/core";

// 表格单元格只能接纳行内节点。图片作为一个原子参与选择、删除和撤销，URL 始终保留输入路径。
export const inlineImageSpec = createInlineContentSpec(
  {
    type: "inlineImage",
    propSchema: {
      url: { default: "" },
      alt: { default: "" },
      title: { default: "" },
    },
    content: "none",
  } as const,
  {
    render({ props }, _update, editor) {
      const dom = document.createElement("span");
      dom.contentEditable = "false";
      dom.title = props.title || props.url;
      const image = document.createElement("img");
      image.alt = props.alt || "图片";
      image.decoding = "async";
      image.draggable = false;
      image.style.cssText =
        "display:inline-block;max-width:100%;max-height:10rem;vertical-align:middle";
      const fallback = document.createElement("span");
      fallback.textContent = props.alt || "图片";
      image.style.display = "none";
      image.addEventListener("load", () => {
        image.style.display = "inline-block";
        fallback.hidden = true;
      });
      dom.append(image, fallback);
      const resolved = editor.resolveFileUrl?.(props.url) ?? props.url;
      void Promise.resolve(resolved)
        .then((url) => {
          if (url) image.src = url;
        })
        .catch(() => {
          /* 加载失败时保留可见的替代文字。 */
        });
      return { dom };
    },
    toExternalHTML({ props }) {
      const dom = document.createElement("img");
      dom.src = props.url;
      dom.alt = props.alt;
      if (props.title) dom.title = props.title;
      return { dom };
    },
  },
);
