import { loadConfig } from './config.mjs';

export function createCliOptions(env = process.env) {
  return { role: 'cli', ...loadConfig(env) };
}
