/**
 * Raw codes shown in words (U16): workspace status, platform staff role, channels and the notes the
 * system writes on a control's history. Each label comes from messages/en.json.
 */
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json';
import { SOURCE_LOCALE, webTranslator } from '../src/i18n/config';
import { channelLabel, historyNote, platformRoleLabel } from '../src/lib/format';

const t = webTranslator(SOURCE_LOCALE, en);

describe('labels for raw codes', () => {
  it('names every workspace status in words', () => {
    for (const s of [
      'PENDING_VERIFICATION',
      'PROVISIONED',
      'CONFIGURING',
      'ACTIVE',
      'SUSPENDED',
      'OFFBOARDING',
      'CLOSED',
    ]) {
      const label = t(`labels.tenantStatus.${s}`);
      expect(label, s).not.toBe(s);
      expect(label, s).not.toContain('_');
    }
    expect(t('labels.tenantStatus.PROVISIONED')).toBe('Created');
  });

  it('names the staff roles', () => {
    expect(platformRoleLabel(t, 'SUPER_ADMIN')).toBe('Super admin');
    expect(platformRoleLabel(t, 'OPERATOR')).toBe('Operator');
    expect(platformRoleLabel(t, 'SUPPORT')).toBe('Support');
    expect(platformRoleLabel(t, 'SOMETHING_NEW')).toBe('SOMETHING_NEW');
  });

  it('writes channels as people do ("SMS", not "Sms")', () => {
    expect(channelLabel(t, 'SMS')).toBe('SMS');
    expect(channelLabel(t, 'MOBILE_APP')).toBe('Mobile app');
    expect(channelLabel(t, 'API')).toBe('API');
    expect(channelLabel(t, 'PRIVACY_CENTRE')).toBe('Privacy centre');
  });

  it('turns system history notes into words and leaves a person’s note as written', () => {
    expect(historyNote(t, 'assessment_started')).toBe('Assessment started');
    expect(historyNote(t, 'approval_withdrawn')).toBe('Approval withdrawn');
    expect(historyNote(t, 'Checked with the DPO')).toBe('Checked with the DPO');
  });
});
