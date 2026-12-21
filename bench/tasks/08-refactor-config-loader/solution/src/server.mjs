import { loadConfig } from './config.mjs';

export function createServerOptions(env = process.env) {
  return { role: 'server', ...loadConfig(env) };
}
