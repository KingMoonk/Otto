export function findShortestPath(edges, start, goal) {
  if (start === goal) return { path: [start], cost: 0 };
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e);
  }
  const q = [[start, [start], 0]];
  const seen = new Set([start]);
  while (q.length > 0) {
    const [u, path, cost] = q.shift();
    for (const e of adj.get(u) || []) {
      if (e.to === goal) return { path: [...path, e.to], cost: cost + e.weight };
      if (!seen.has(e.to)) {
        seen.add(e.to);
        q.push([e.to, [...path, e.to], cost + e.weight]);
      }
    }
  }
  return null;
}
