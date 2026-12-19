'use client';

import { useEffect, useState } from 'react';

/**
 * The reporting clock: time left until the deadline the API returned (`effective_report_due_at`), or how
 * long it is overdue. The deadline itself is the server's; this only shows the difference to "now" and
 * refreshes every 30 seconds.
 */
export function DeadlineClock({ dueAt, stopped }: { dueAt: string; stopped: boolean }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (now === null) return <span data-testid="clock">…</span>;
  const diff = new Date(dueAt).getTime() - now;
  const abs = Math.abs(diff);
  const hours = Math.floor(abs / 3_600_000);
  const minutes = Math.floor((abs % 3_600_000) / 60_000);
  const text = `${hours} h ${minutes} min`;
  if (stopped) return <span data-testid="clock">Incident closed</span>;
  return diff >= 0 ? (
    <span data-testid="clock">{text} left</span>
  ) : (
    <span data-testid="clock" className="font-semibold text-destructive">
      Overdue by {text}
    </span>
  );
}
