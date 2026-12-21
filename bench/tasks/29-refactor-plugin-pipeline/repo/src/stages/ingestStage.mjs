export async function runIngest(plugins, event, options) {
  let cur = event;
  for (const p of plugins) cur = await p.run(cur);
  return { event: cur, droppedBy: null, errors: [], ran: plugins.map((p) => p.name) };
}
