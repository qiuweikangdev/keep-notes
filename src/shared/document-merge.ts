// 输入通常只改变一个连续区域。无法确定两端的修改互不重叠时，保留独立草稿。
export function changedRange(base: string, next: string) {
  let start = 0;
  let end = base.length;
  let nextEnd = next.length;
  while (start < end && start < nextEnd && base[start] === next[start]) start++;
  while (
    end > start &&
    nextEnd > start &&
    base[end - 1] === next[nextEnd - 1]
  ) {
    end--;
    nextEnd--;
  }
  return { start, end, text: next.slice(start, nextEnd) };
}

export function mergeDocumentEdits(
  base: string,
  local: string,
  incoming: string,
): string | null {
  if (base === local || local === incoming) return incoming;
  if (base === incoming) return local;
  const a = changedRange(base, local);
  const b = changedRange(base, incoming);
  const [left, right] = a.start <= b.start ? [a, b] : [b, a];
  // 同一点插入、删除与紧邻追加都可能是对同一个值的修改，不能直接拼接。
  if (left.end >= right.start) return null;
  return (
    base.slice(0, left.start) +
    left.text +
    base.slice(left.end, right.start) +
    right.text +
    base.slice(right.end)
  );
}
