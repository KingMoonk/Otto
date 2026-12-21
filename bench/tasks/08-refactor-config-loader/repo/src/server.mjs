export function createServerOptions(env = process.env) {
  const port = Number(env.APP_PORT || 3000);
  const timeoutMs = Number(env.APP_TIMEOUT_MS || 5000);
  const logLevel = env.APP_LOG_LEVEL || 'info';
  return { role: 'server', port, timeoutMs, logLevel };
}
