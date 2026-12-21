export function resolveBuildOrder(graph) {
  const nodes = Object.keys(graph).sort();
  const nodeSet = new Set(nodes);
  const inDegree = new Map(nodes.map((n) => [n, 0]));
  const dependents = new Map(nodes.map((n) => [n, []]));

  for (const n of nodes) {
    for (const dep of graph[n] || []) {
      if (!nodeSet.has(dep)) throw new Error(`Unknown dependency "${dep}" referenced by "${n}"`);
      inDegree.set(n, inDegree.get(n) + 1);
      dependents.get(dep).push(n);
    }
  }

  const ready = nodes.filter((n) => inDegree.get(n) === 0).sort();
  const order = [];
  while (ready.length > 0) {
    const cur = ready.shift();
    order.push(cur);
    for (const next of dependents.get(cur)) {
      const deg = inDegree.get(next) - 1;
      inDegree.set(next, deg);
      if (deg === 0) {
        ready.push(next);
        ready.sort();
      }
    }
  }

  if (order.length !== nodes.length) {
    // Find an explicit cycle path for CycleError
    const state = new Map();
    const stack = [];
    let cyclePath = [];
    const dfs = (u) => {
      state.set(u, 1);
      stack.push(u);
      for (const dep of graph[u] || []) {
        if (state.get(dep) === 1) {
          const idx = stack.indexOf(dep);
          cyclePath = [...stack.slice(idx), dep];
          return true;
        }
        if (!state.has(dep) && dfs(dep)) return true;
      }
      stack.pop();
      state.set(u, 2);
      return false;
    };
    for (const n of nodes) {
      if (!state.has(n) && dfs(n)) break;
    }
    const err = new Error(`Dependency cycle detected: ${cyclePath.join(' -> ')}`);
    err.name = 'CycleError';
    throw err;
  }

  return order;
}

export function affectedTargets(graph, changedTargets) {
  const nodes = Object.keys(graph);
  const dependents = new Map(nodes.map((n) => [n, []]));
  for (const n of nodes) {
    for (const dep of graph[n] || []) {
      if (dependents.has(dep)) dependents.get(dep).push(n);
    }
  }
  const visited = new Set();
  const queue = [...changedTargets];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const parent of dependents.get(cur) || []) {
      if (!visited.has(parent)) queue.push(parent);
    }
  }
  return [...visited].sort();
}
