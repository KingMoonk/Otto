import { runPluginPipeline } from '../pipeline/engine.mjs';

export function runEnrich(plugins, event, options) {
  return runPluginPipeline(plugins, event, options);
}
