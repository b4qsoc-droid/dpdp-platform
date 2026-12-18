/**
 * Structured logging that cannot leak an address: every string field is checked and anything that
 * looks like an email address is replaced. Log ids, codes and counts, never messages from libraries
 * (an SMTP or Redis error text can contain an address).
 */
const EMAIL = /[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+/g;

type Field = string | number | boolean | null | undefined;

export function scrub(value: Field): Field {
  return typeof value === 'string' ? value.replace(EMAIL, '[redacted]') : value;
}

export type LogSink = (line: string) => void;

let sink: LogSink = (line) => process.stdout.write(`${line}\n`);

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
  const clean: Record<string, Field> = {};
  for (const [k, v] of Object.entries(fields)) clean[k] = scrub(v);
  sink(JSON.stringify({ t: new Date().toISOString(), level, event: scrub(event), ...clean }));
}
