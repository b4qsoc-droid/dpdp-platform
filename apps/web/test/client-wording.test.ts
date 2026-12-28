/**
 * Client-facing wording (pre-launch polish, D1). Screens a client sees must not describe the product as
 * unfinished in general terms, nor talk like a developer (commands, set-up notes, phase names,
 * repository paths). Specific, true limits ("not available yet" on one feature) stay allowed.
 * The platform console (`admin.*`) is for staff and is not checked here.
 */
import { flattenMessages } from '@dpdp/i18n';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';

const flat = flattenMessages(en);
const clientMessages = Object.entries(flat).filter(([key]) => !key.startsWith('admin.'));

describe('client-facing wording', () => {
  it('the sign-in, sign-up and invitation footer does not call the product unfinished', () => {
    expect(flat['auth.workInProgress']).toBeUndefined();
    expect(flat['auth.helpFooter']).toBeDefined();
    const auth = Object.entries(flat).filter(([key]) => key.startsWith('auth.'));
    expect(auth.filter(([, m]) => /work in progress|not built/i.test(m))).toEqual([]);
  });

  it('checks a real set of messages', () => {
    expect(clientMessages.length).toBeGreaterThan(1000);
  });
});
