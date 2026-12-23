'use client';

import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface ToastInput {
  title: string;
  description?: string;
  variant?: 'default' | 'success' | 'destructive';
}
type ToastItem = ToastInput & { id: number };

const ToastContext = createContext<(toast: ToastInput) => void>(() => {});

/**
 * Short confirmations that do not need to stay on the page ("Link copied"). Anything a person must be
 * able to read again, or that a test or audit relies on, belongs in an inline Alert instead. The
 * region is aria-live (polite), so screen readers announce each toast once.
 */
export function ToastProvider({
  children,
  closeLabel,
  durationMs = 6000,
}: {
  children: ReactNode;
  /** Accessible name of each toast's close button (the design system has no strings of its own). */
  closeLabel: string;
  durationMs?: number;
}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((l) => l.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (toast: ToastInput) => {
      const id = ++seq.current;
      setToasts((l) => [...l, { ...toast, id }]);
      window.setTimeout(() => dismiss(id), durationMs);
    },
    [dismiss, durationMs],
  );
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-4 bottom-4 z-[60] grid w-[min(24rem,calc(100vw-2rem))] gap-2"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={cn(
              'pointer-events-auto flex items-start gap-3 rounded-xl border bg-card p-3.5 text-sm shadow-lg',
              toast.variant === 'destructive' && 'border-destructive/40',
            )}
          >
            {toast.variant === 'success' ? (
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            ) : toast.variant === 'destructive' ? (
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 flex-1">
              <p className="font-medium text-foreground">{toast.title}</p>
              {toast.description ? (
                <p className="mt-0.5 text-muted-foreground">{toast.description}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              className="-m-1 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-4" aria-hidden="true" />
              <span className="sr-only">{closeLabel}</span>
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** `const toast = useToast(); toast({ title: t('…'), variant: 'success' })` inside a ToastProvider. */
export function useToast() {
  return useContext(ToastContext);
}
