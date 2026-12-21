import { runPluginPipeline } from '../pipeline/engine.mjs';

export function runExport(plugins, event, options) {
  return runPluginPipeline(plugins, event, options);
}
