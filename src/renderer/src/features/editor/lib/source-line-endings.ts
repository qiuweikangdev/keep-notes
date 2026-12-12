/** textarea 的值和选区始终按 LF 计数，文件内容则保留原来的换行符。 */
export function sourceToTextarea(value: string): string {
  return value.includes("\r") ? value.replace(/\r\n?/g, "\n") : value;
}

export function restoreSourceLineEndings(
  original: string,
  next: string,
): string {
  if (!original.includes("\r")) return next;
  const breaks = original.match(/\r\n?|\n/g);
  if (!breaks) return next;
  const first = breaks[0];
  if (breaks.every((item) => item === first))
    return next.replaceAll("\n", first);

  // 混合换行时，从两端对齐未改动的内容，避免在文首增删一行改变后续行尾。
  const before = sourceToTextarea(original);
  let i = before.length;
  let j = next.length;
  let tail = breaks.length;
  while (i && j && before[i - 1] === next[j - 1]) {
    if (before[--i] === "\n") tail--;
    j--;
  }
  let line = 0;
  const endingAt = (offset: number) =>
    offset >= j ? breaks[tail] : line < tail ? breaks[line] : first;
  return next.replace(/\n/g, (_, offset: number) => {
    const ending = endingAt(offset);
    if (offset >= j) tail++;
    else if (line < tail) line++;
    // 删除空行缩进后，原本分开的 CR 和 LF 会被读成一次换行。只将此处的 CR 补成 CRLF。
    if (
      ending === "\r" &&
      next[offset + 1] === "\n" &&
      endingAt(offset + 1) === "\n"
    )
      return "\r\n";
    return ending;
  });
}
