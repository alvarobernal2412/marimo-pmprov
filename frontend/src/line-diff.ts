// A line diff for the banner that marks an agent's edit of a cell (cell-edits.ts): the logic that needs no DOM, tested with `npm test`.

export type DiffKind = "same" | "add" | "del";
export interface DiffRow {
  kind: DiffKind;
  text: string;
}
export type CompactRow = DiffRow | { kind: "gap"; count: number };

function linesOf(text: string): string[] {
  const normal = text.replace(/\r\n?/g, "\n");
  return normal === "" ? [] : normal.split("\n");
}

// The lines of `before` and `after` in order, each marked unchanged, added or deleted (longest common subsequence over lines; a
// changed line is a deletion followed by an addition). CRLF and LF compare equal.
export function lineDiff(before: string, after: string): DiffRow[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const n = a.length;
  const m = b.length;
  // lcs[i][j]: length of the common subsequence of a[i..] and b[j..]
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ kind: "same", text: a[i] });
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      rows.push({ kind: "del", text: a[i] });
      i += 1;
    } else {
      rows.push({ kind: "add", text: b[j] });
      j += 1;
    }
  }
  for (; i < n; i += 1) rows.push({ kind: "del", text: a[i] });
  for (; j < m; j += 1) rows.push({ kind: "add", text: b[j] });
  return rows;
}

// The changed rows with `context` unchanged rows around them; a run of unchanged rows left out is one `gap` row with its length.
export function compactDiff(rows: readonly DiffRow[], context = 2): CompactRow[] {
  const keep = rows.map((row) => row.kind !== "same");
  const near = rows.map(() => false);
  rows.forEach((_, index) => {
    if (!keep[index]) return;
    for (let k = Math.max(0, index - context); k <= Math.min(rows.length - 1, index + context); k += 1) near[k] = true;
  });
  const out: CompactRow[] = [];
  let skipped = 0;
  rows.forEach((row, index) => {
    if (near[index]) {
      if (skipped > 0) out.push({ kind: "gap", count: skipped });
      skipped = 0;
      out.push(row);
    } else {
      skipped += 1;
    }
  });
  if (skipped > 0) out.push({ kind: "gap", count: skipped });
  return out;
}
