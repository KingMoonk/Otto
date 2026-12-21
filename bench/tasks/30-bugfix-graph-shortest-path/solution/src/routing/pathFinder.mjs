function comparePaths(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

export function findShortestPath(edges, start, goal) {
  if (start === goal) return { path: [start], cost: 0 };
  const adj = new Map();
  for (const e of edges) {
    if (e.disabled) continue;
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e);
  }

  const best = new Map([[start, { cost: 0, path: [start] }]]);
  const visited = new Set();

  while (true) {
    let cur = null;
    let curRec = null;
    for (const [node, rec] of best.entries()) {
      if (visited.has(node)) continue;
      if (
        !curRec ||
        rec.cost < curRec.cost ||
        (rec.cost === curRec.cost && comparePaths(rec.path, curRec.path) < 0)
      ) {
        cur = node;
        curRec = rec;
      }
    }
    if (cur === null) break;
    if (cur === goal) return { path: curRec.path, cost: curRec.cost };
    visited.add(cur);

    for (const e of adj.get(cur) || []) {
      const nextCost = curRec.cost + e.weight;
      const nextPath = [...curRec.path, e.to];
      const prev = best.get(e.to);
      if (
        !prev ||
        nextCost < prev.cost ||
        (nextCost === prev.cost && comparePaths(nextPath, prev.path) < 0)
      ) {
        best.set(e.to, { cost: nextCost, path: nextPath });
      }
    }
  }
  return null;
}
