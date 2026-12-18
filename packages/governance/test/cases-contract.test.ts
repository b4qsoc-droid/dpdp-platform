import { CASE_CREATABLE_TYPES, CASE_STATUSES, CASE_TYPES } from '@dpdp/shared-types';
import { describe, expect, it } from 'vitest';
import { CASE_STATUSES as ENGINE_STATUSES, CASE_TYPES as ENGINE_TYPES } from '../src/index.js';

// D2 uses the contract in @dpdp/shared-types without importing this package. These tests keep the
// engine and the contract from drifting apart.
describe('case engine matches the shared contract', () => {
  it('has the same case types', () => {
    expect([...ENGINE_TYPES].sort()).toEqual([...CASE_TYPES].sort());
  });

  it('has the same workflow states, in the same order, for every case type', () => {
    expect(ENGINE_STATUSES).toEqual(CASE_STATUSES);
  });

  it('only D3 case types are creatable over REST', () => {
    for (const t of CASE_CREATABLE_TYPES) expect(ENGINE_TYPES).toContain(t);
    expect(CASE_CREATABLE_TYPES).not.toContain('rights');
    expect(CASE_CREATABLE_TYPES).not.toContain('grievance');
  });
});
