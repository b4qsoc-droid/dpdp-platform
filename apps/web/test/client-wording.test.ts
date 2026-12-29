/**
 * Client-facing wording (pre-launch polish, D1). Screens a client sees must not describe the product as
 * unfinished in general terms, nor talk like a developer (commands, set-up notes, phase names,
 * repository paths). Specific, true limits ("not available yet" on one feature) stay allowed.
 * The platform console is for staff and is not checked here: `admin.*`, and `catalogues.*`, which only
 * the console's catalogue screens use.
 */
import { flattenMessages } from '@dpdp/i18n';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';

const flat = flattenMessages(en);
const STAFF_ONLY = ['admin.', 'catalogues.'];
const clientMessages = Object.entries(flat).filter(
  ([key]) => !STAFF_ONLY.some((prefix) => key.startsWith(prefix)),
);

describe('client-facing wording', () => {
  it('the sign-in, sign-up and invitation footer does not call the product unfinished', () => {
    expect(flat['auth.workInProgress']).toBeUndefined();
    expect(flat['auth.helpFooter']).toBeDefined();
    const auth = Object.entries(flat).filter(([key]) => key.startsWith('auth.'));
    expect(auth.filter(([, m]) => /work in progress|not built/i.test(m))).toEqual([]);
  });

  it('no client message talks like a developer (commands, set-up notes, phases, repository paths)', () => {
    const developerWording =
      /pnpm|worker:start|local set-up|this environment|Phase \d|docs\/|packages\/|README|\w\.md\b/i;
    expect(clientMessages.filter(([, m]) => developerWording.test(m))).toEqual([]);
  });

  it('the SDK host stays a visible placeholder and says that support gives the address', () => {
    expect(flat['consent.developers.installBody']).toContain('<sdk-host>');
    expect(flat['consent.developers.installBody']).toMatch(/support gives you/);
    expect(flat['consent.applications.installNote']).toContain('<code>{host}</code>');
    expect(flat['consent.applications.installNote']).toMatch(/support gives you/);
  });

  it('checks a real set of messages', () => {
    expect(clientMessages.length).toBeGreaterThan(1000);
  });
});
