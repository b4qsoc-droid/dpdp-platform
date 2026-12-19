/**
 * Structured JSON logger. One line per event on stdout (the platform collects stdout; nothing is
 * written to files). Every field passes through redaction. `request_id` is a first-class field.
 */
import { errorFields, redactString, redactValue, type LogValue } from './redact.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogSink = (line: string) => void;
export type LogFields = Record<string, unknown>;

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** Same logger with fields added to every line (for example `request_id`). */
  child(fields: LogFields): Logger;
  /** Logs at error level with the error's class and code only. */
  failure(event: string, error: unknown, fields?: LogFields): void;
}

export interface LoggerOptions {
  /** `web`, `worker`, ... Appears as `service` on every line. */
  service: string;
  level?: LogLevel;
  /** Defaults to stdout. */
  sink?: LogSink;
}

const defaultSink: LogSink = (line) => process.stdout.write(`${line}\n`);

export function parseLogLevel(value: string | undefined): LogLevel {
  return value === 'debug' || value === 'info' || value === 'warn' || value === 'error'
    ? value
    : 'info';
}

export function createLogger(options: LoggerOptions, bound: LogFields = {}): Logger {
  const threshold = ORDER[options.level ?? parseLogLevel(process.env.LOG_LEVEL)];
  const sinkOf = () => options.sink ?? defaultSink;

  const emit = (level: LogLevel, event: string, fields: LogFields = {}): void => {
    if (ORDER[level] < threshold) return;
    const merged = redactValue({ ...bound, ...fields }) as Record<string, LogValue>;
    // Reserved keys always win over a field of the same name.
    const line = {
      ...merged,
      t: new Date().toISOString(),
      level,
      service: options.service,
      event: redactString(event),
    };
    let text: string;
    try {
      text = JSON.stringify(line);
    } catch {
      text = JSON.stringify({ t: line.t, level, service: options.service, event: 'log_failed' });
    }
    sinkOf()(text);
  };

  return {
    debug: (event, fields) => emit('debug', event, fields),
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields),
    child: (fields) => createLogger(options, { ...bound, ...fields }),
    failure: (event, error, fields) => emit('error', event, { ...fields, ...errorFields(error) }),
  };
}
