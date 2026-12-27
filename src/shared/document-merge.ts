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

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
type Edit = ReturnType<typeof changedRange>;

function changesSameValue(base: string, left: Edit, right: Edit) {
  // UTF-16 位置分开，仍可能分别改到同一个组合字符或连写表情的两端。
  const part = graphemes.segment(base).containing(left.end);
  if (
    part &&
    part.index < left.end &&
    part.index + part.segment.length > right.start
  )
    return true;

  // 1 分别改成 21 和 13，或在小数点两边分别改数，都不能合成第三个数。
  const gap = base.slice(left.end, right.start);
  if (!/^[\p{Nd}.,，．]+$/u.test(gap)) return false;
  const endsNumber = /[\p{Nd}.,，．+−-]$/u;
  const startsNumber = /^[\p{Nd}.,，．%％]/u;
  return (
    (endsNumber.test(left.text) ||
      endsNumber.test(base.slice(left.start, left.end))) &&
    (startsNumber.test(right.text) ||
      startsNumber.test(base.slice(right.start, right.end)))
  );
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
  if (left.end >= right.start || changesSameValue(base, left, right))
    return null;
  return (
    base.slice(0, left.start) +
    left.text +
    base.slice(left.end, right.start) +
    right.text +
    base.slice(right.end)
  );
}
