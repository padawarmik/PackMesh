export type DiffLine = { sign: "+" | "-" | " "; text: string } | { skipped: number };

/** Changed lines with three unchanged lines around them. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.split("\n") : [], b = after ? after.split("\n") : [];
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end), y = b.slice(start, b.length - end);
  const lines: { sign: "+" | "-" | " "; text: string }[] = a.slice(0, start).map(text => ({ sign: " ", text }));
  // Longest common subsequence. Very large changes are shown as one replaced block.
  const width = y.length + 1;
  const small = x.length * y.length <= 4_000_000;
  const lcs = new Uint32Array(small ? (x.length + 1) * width : 0);
  if (small)
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        lcs[i * width + j] = x[i] === y[j] ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (small && i < x.length && j < y.length && x[i] === y[j]) {
      lines.push({ sign: " ", text: x[i++] });
      j++;
    } else if (i < x.length && (!small || j === y.length || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]))
      lines.push({ sign: "-", text: x[i++] });
    else lines.push({ sign: "+", text: y[j++] });
  }
  lines.push(...a.slice(a.length - end).map(text => ({ sign: " " as const, text })));

  const near = lines.map((_, k) => lines.slice(Math.max(0, k - 3), k + 4).some(line => line.sign !== " "));
  const result: DiffLine[] = [];
  lines.forEach((line, k) => {
    const last = result.at(-1);
    if (near[k]) result.push(line);
    else if (last && "skipped" in last) last.skipped++;
    else result.push({ skipped: 1 });
  });
  return result;
}
