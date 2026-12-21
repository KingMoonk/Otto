export async function runPluginPipeline(plugins, event, options = {}) {
  const ordered = plugins
    .map((p, idx) => ({ p, idx, prio: Number(p.priority ?? 0) }))
    .sort((a, b) => a.prio - b.prio || a.idx - b.idx)
    .map((x) => x.p);

  let cur = event;
  const ran = [];
  const errors = [];
  for (const plugin of ordered) {
    ran.push(plugin.name);
    try {
      const next = await plugin.run(cur);
      if (next === null) {
        return { event: null, droppedBy: plugin.name, errors, ran };
      }
      if (next !== undefined) cur = next;
    } catch (err) {
      if (!options?.continueOnError) throw err;
      errors.push({ plugin: plugin.name, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { event: cur, droppedBy: null, errors, ran };
}
