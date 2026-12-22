'use client';

import { Input } from '@dpdp/ui';
import { Field } from '@/components/field';
import { useT } from '@/i18n/client';

/** Reads a chosen .csv file in the browser into the textarea `targetId`. The file itself is never uploaded. */
export function CsvFileLoader({ targetId }: { targetId: string }) {
  const t = useT();
  return (
    <Field
      id="csv-file"
      label={t('consent.imports.chooseFile')}
      hint={t('consent.imports.fileHint')}
    >
      <Input
        id="csv-file"
        type="file"
        accept=".csv,text/csv,text/plain"
        onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          const area = document.getElementById(targetId) as HTMLTextAreaElement | null;
          if (file && area) area.value = await file.text();
        }}
      />
    </Field>
  );
}
