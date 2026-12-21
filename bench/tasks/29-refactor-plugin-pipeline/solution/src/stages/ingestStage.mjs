import { runPluginPipeline } from '../pipeline/engine.mjs';

export function runIngest(plugins, event, options) {
  return runPluginPipeline(plugins, event, options);
}
