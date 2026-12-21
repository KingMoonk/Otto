export function createWorkerOptions(env = process.env) {
  const port = Number(env.APP_PORT || 8080); // inconsistent default
  const timeoutMs = Number(env.APP_TIMEOUT_MS || 1000); // inconsistent default
  const logLevel = env.APP_LOG_LEVEL || 'debug'; // inconsistent default
  return { role: 'worker', port, timeoutMs, logLevel };
}
