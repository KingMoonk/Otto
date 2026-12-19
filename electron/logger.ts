import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';

export interface DiagnosticLogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  scope: string;
  message: string;
  details?: string;
}

export class DiagnosticLogger {
  private logFile: string;
  private entries: DiagnosticLogEntry[] = [];
  private listeners: ((entry: DiagnosticLogEntry) => void)[] = [];
  private fileBytes = -1;
  /** The log used to grow forever; rotate to `simpleagent.log.1` once it passes this size. */
  private static readonly MAX_LOG_BYTES = 5 * 1024 * 1024;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.logFile = path.join(dataDir, 'simpleagent.log');
  }

  onEntry(cb: (entry: DiagnosticLogEntry) => void): void {
    this.listeners.push(cb);
  }

  getEntries(): DiagnosticLogEntry[] {
    return [...this.entries];
  }

  getLogFilePath(): string {
    return this.logFile;
  }

  clear(): void {
    this.entries = [];
    try {
      fs.writeFileSync(this.logFile, '', 'utf8');
      this.fileBytes = 0;
    } catch {
      // ignore
    }
  }

  log(level: LogLevel, scope: string, message: string, details?: unknown): DiagnosticLogEntry {
    const detailStr =
      details === undefined
        ? undefined
        : details instanceof Error
          ? details.stack || details.message
          : typeof details === 'string'
            ? details
            : (() => {
                try {
                  return JSON.stringify(details) ?? String(details);
                } catch {
                  // circular / BigInt payloads must not make logging itself throw
                  return String(details);
                }
              })();

    const entry: DiagnosticLogEntry = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      level,
      scope,
      message,
      details: detailStr?.slice(0, 1200),
    };

    this.entries = [entry, ...this.entries].slice(0, 300);

    const line = `[${new Date(entry.timestamp).toISOString()}] [${level.toUpperCase()}] [${scope}] ${message}${detailStr ? ` :: ${detailStr.replace(/\s+/g, ' ').slice(0, 400)}` : ''}\n`;
    try {
      if (this.fileBytes < 0) {
        try {
          this.fileBytes = fs.statSync(this.logFile).size;
        } catch {
          this.fileBytes = 0;
        }
      }
      if (this.fileBytes > DiagnosticLogger.MAX_LOG_BYTES) {
        try {
          fs.renameSync(this.logFile, `${this.logFile}.1`);
        } catch {
          // ignore
        }
        this.fileBytes = 0;
      }
      fs.appendFileSync(this.logFile, line, 'utf8');
      this.fileBytes += Buffer.byteLength(line);
    } catch {
      // ignore disk write errors
    }

    for (const fn of this.listeners) {
      try {
        fn(entry);
      } catch {
        // ignore listener errors
      }
    }

    return entry;
  }

  info(scope: string, message: string, details?: unknown): void {
    this.log('info', scope, message, details);
  }

  warn(scope: string, message: string, details?: unknown): void {
    this.log('warn', scope, message, details);
  }

  error(scope: string, message: string, details?: unknown): void {
    this.log('error', scope, message, details);
  }
}
