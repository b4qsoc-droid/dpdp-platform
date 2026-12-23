'use client';

import { Monitor, Moon, Sun, cn, type LucideIcon } from '@dpdp/ui';
import { useEffect, useState } from 'react';
import { useT } from '@/i18n/client';
import { readThemeChoice, storeThemeChoice, type ThemeChoice } from '@/lib/theme';

const OPTIONS: Array<{ value: ThemeChoice; key: string; Icon: LucideIcon }> = [
  { value: 'system', key: 'theme.system', Icon: Monitor },
  { value: 'light', key: 'theme.light', Icon: Sun },
  { value: 'dark', key: 'theme.dark', Icon: Moon },
];

/** Three-way switch: follow the system (default), light or dark. Remembered on this device. */
export function ThemeToggle({ className }: { className?: string }) {
  const t = useT();
  // 'system' until mounted: the server cannot know the stored choice.
  const [choice, setChoice] = useState<ThemeChoice>('system');
  useEffect(() => setChoice(readThemeChoice()), []);

  function choose(value: ThemeChoice) {
    setChoice(value);
    storeThemeChoice(value);
  }

  return (
    <div
      role="group"
      aria-label={t('theme.label')}
      className={cn('inline-flex items-center gap-0.5 rounded-lg border bg-muted p-0.5', className)}
    >
      {OPTIONS.map(({ value, key, Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={choice === value}
          title={t(key)}
          onClick={() => choose(value)}
          className={cn(
            'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            choice === value && 'bg-card text-foreground shadow-card',
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
          <span className="sr-only">{t(key)}</span>
        </button>
      ))}
    </div>
  );
}
