type CodeBlockVisibility = (visible: boolean) => void;

const targets = new WeakMap<Element, CodeBlockVisibility>();
let observer: IntersectionObserver | null = null;
let observedCount = 0;

// 所有代码块共用一个观察器，屏外保留可定位的纯文本，滚动容器边缘提前挂载交互视图。
export function observeCodeBlock(
  shell: HTMLElement,
  onVisibility: CodeBlockVisibility,
): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onVisibility(true);
    return () => {};
  }
  const margin = "320px 0px";
  const options = { rootMargin: margin, scrollMargin: margin };
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      targets.get(entry.target)?.(entry.isIntersecting);
  }, options);
  targets.set(shell, onVisibility);
  observedCount++;
  observer.observe(shell);

  return () => {
    if (!targets.delete(shell)) return;
    observer?.unobserve(shell);
    if (--observedCount === 0) {
      observer?.disconnect();
      observer = null;
    }
  };
}

// 查找和选区跳转可以先于可见性通知，只激活明确命中的代码块，不能挂载所有匹配项。
export function ensureCodeBlockView(root: ParentNode | null): void {
  const shell =
    root instanceof Element && targets.has(root)
      ? root
      : root?.querySelector(".editor-code-block-shell");
  if (shell) targets.get(shell)?.(true);
}
