/**
 * Worker logging: one JSON line per event on stdout, built on @dpdp/logging. Every field is redacted
 * by key name and by value shape (addresses, tokens, cookies, keys, S3 credentials), so a careless
 * field cannot leak. Log ids, codes and counts, never messages from libraries (an SMTP or Redis error
 * text can contain an address): use `errorCode` / `errorFields`.
 */
import { createLogger, redactString, type LogSink } from '@dpdp/logging';

type Field = string | number | boolean | null | undefined;

/** Kept for callers that clean a single string. */
export function scrub(value: Field): Field {
  return typeof value === 'string' ? redactString(value) : value;
}

export type { LogSink };

let sink: LogSink = (line) => process.stdout.write(`${line}\n`);

const logger = createLogger({ service: 'worker', sink: (line) => sink(line) });

/** Tests capture output here. */
export function setLogSink(next: LogSink): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

export function log(
  level: 'info' | 'warn' | 'error',
  event: string,
  fields: Record<string, Field> = {},
) {
  logger[level](event, fields);
}
