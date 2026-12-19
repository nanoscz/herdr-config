// Line diff (Myers, O((N+M)·D)) between the committed text and the buffer being edited.

/**
 * Returns { added: Set<newLine>, removed: Map<newLine, oldLine[]> }: lines only in `b`, and the
 * lines only in `a`, keyed by the line of `b` they appear before (b.length = at the end).
 * Gives up (returns null) when the edit distance passes `maxD`, to stay cheap.
 */
export function diffLines(a, b, maxD = 2000) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const added = new Set(), removed = new Map();
  const remove = (oldLine, beforeNew) => { const list = removed.get(beforeNew); if (list) list.push(oldLine); else removed.set(beforeNew, [oldLine]); };
  const N = endA - start, M = endB - start;
  if (N === 0) { for (let j = start; j < endB; j++) added.add(j); return { added, removed }; }
  if (M === 0) { for (let i = start; i < endA; i++) remove(i, start); return { added, removed }; }

  // Myers forward pass, keeping each round's furthest points to walk back the path.
  const max = Math.min(N + M, maxD), off = max + 1, trace = [];
  let v = new Int32Array(2 * max + 3), found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && a[start + x] === b[start + y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { found = d; break; }
    }
    if (found >= 0) { trace.push(v.slice()); break; }
  }
  if (found < 0) return null;

  // Walk back from (N, M), recording inserts and deletes.
  let x = N, y = M;
  const ops = [];
  for (let d = found; d > 0; d--) {
    const vp = trace[d], k = x - y;
    const down = k === -d || (k !== d && vp[off + k - 1] < vp[off + k + 1]);
    const pk = down ? k + 1 : k - 1, px = vp[off + pk], py = px - pk;
    while (x > px && y > py) { x--; y--; }
    if (down) ops.push(["add", y - 1 + 1 - 1 + 0, py]); // b[py] inserted
    else ops.push(["del", px, py]);                     // a[px] deleted, before b[py]
    x = px; y = py;
  }
  for (const [op, i, j] of ops.reverse()) {
    if (op === "add") added.add(start + j);
    else remove(start + i, start + j);
  }
  // Removed lines keep their file order inside each group.
  for (const list of removed.values()) list.sort((p, q) => p - q);
  return { added, removed };
}
