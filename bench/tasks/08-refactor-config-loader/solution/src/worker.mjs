import { loadConfig } from './config.mjs';

export function createWorkerOptions(env = process.env) {
  return { role: 'worker', ...loadConfig(env) };
}
