import { createLogger } from '@dpdp/logging';

/** The web process's logger: one JSON line per event on stdout, redacted (see @dpdp/logging). */
export const logger = createLogger({ service: 'web' });
