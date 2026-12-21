export function createCliOptions(env = process.env) {
  const port = parseInt(env.APP_PORT || '3000', 10);
  const timeoutMs = parseInt(env.APP_TIMEOUT_MS || '5000', 10);
  const logLevel = (env.APP_LOG_LEVEL || 'info').toLowerCase();
  return { role: 'cli', port, timeoutMs, logLevel };
}
