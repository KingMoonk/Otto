const VALID_LEVELS = new Set(['debug', 'info', 'warn', 'error']);

export function loadConfig(env = process.env) {
  const rawPort = env.APP_PORT !== undefined && String(env.APP_PORT).trim() !== '' ? String(env.APP_PORT).trim() : '3000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError(`Invalid APP_PORT: ${rawPort}`);
  }

  const rawTimeout = env.APP_TIMEOUT_MS !== undefined && String(env.APP_TIMEOUT_MS).trim() !== '' ? String(env.APP_TIMEOUT_MS).trim() : '5000';
  const timeoutMs = Number(rawTimeout);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(`Invalid APP_TIMEOUT_MS: ${rawTimeout}`);
  }

  const logLevel = (env.APP_LOG_LEVEL !== undefined && String(env.APP_LOG_LEVEL).trim() !== '' ? String(env.APP_LOG_LEVEL).trim() : 'info').toLowerCase();
  if (!VALID_LEVELS.has(logLevel)) {
    throw new Error(`Invalid APP_LOG_LEVEL: ${logLevel}`);
  }

  return { port, timeoutMs, logLevel };
}
