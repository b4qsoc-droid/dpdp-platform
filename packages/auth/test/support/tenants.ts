/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are dynamic JSON checked field by field */
/**
 * Shared scaffolding for the HTTP tests of M34 reports and the M06 dashboard: people with a real session,
 * a workspace with a plan, members of any role, and a synthetic assessment inserted as the owner role.
 */
import { randomBytes } from 'node:crypto';
import {
  seedMembership,
  seedTenant,
  seedVerifiedControl,
  type OwnerClient,
} from '@dpdp/database/test-support';
import { expect } from 'vitest';
import type { AuthServer } from '../../src/server.js';
import { MODULES } from '../../src/rbac.js';
import {
  Browser,
  enrollMfa,
  selectTenant,
  signUpVerifiedAndSignIn,
  uniqueEmail,
} from './helpers.js';

export type Role =
  'CLIENT_ADMIN' | 'PRIVACY_OFFICER' | 'CONSULTANT' | 'DEPARTMENT_OWNER' | 'AUDITOR';
export interface Actor {
  browser: Browser;
  userId: string;
}
export interface Res<T = any> {
  status: number;
  body: T;
}

export const call = async <T = any>(
  a: Actor,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<Res<T>> => {
  const res = await a.browser.fetch(path, {
    method,
    ...(body === undefined ? {} : { body }),
    ...(headers ? { headers } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
};
export const code = (r: Res) => r.body?.error?.code;

export interface Workspace {
  tenantId: string;
  admin: Actor;
  as(role: Role, opts?: { auditScope?: string }): Promise<Actor>;
}

export interface Harness {
  person(label: string, mfa: boolean): Promise<Actor>;
  plan(keys: string[]): Promise<{ id: string }>;
  workspace(planId: string): Promise<Workspace>;
  allModules(): string[];
}

export function harness(server: () => AuthServer, owner: () => OwnerClient): Harness {
  const person = async (label: string, mfa: boolean): Promise<Actor> => {
    const browser = new Browser(server());
    const userId = await signUpVerifiedAndSignIn(browser, uniqueEmail(label));
    if (mfa) await enrollMfa(browser);
    return { browser, userId };
  };

  const plan = (keys: string[]): Promise<{ id: string }> =>
    owner().plan.create({
      data: {
        code: `PLAN-${randomBytes(4).toString('hex')}`,
        name: 'Plan (test)',
        entitlements: {
          create: [
            ...keys.map((featureKey) => ({ featureKey, enabled: true })),
            { featureKey: 'limit.users', enabled: true, limitValue: 20 },
          ],
        },
      },
    });

  const workspace = async (planId: string): Promise<Workspace> => {
    const admin = await person('ws-admin', true);
    const tenant = await seedTenant(owner(), admin.userId, 'ACTIVE');
    await seedMembership(owner(), tenant.id, admin.userId, 'CLIENT_ADMIN');
    await owner().subscription.create({
      data: {
        tenantId: tenant.id,
        planId,
        status: 'ACTIVE',
        startsAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    expect((await selectTenant(admin.browser, tenant.id)).status).toBe(200);
    return {
      tenantId: tenant.id,
      admin,
      async as(role, opts = {}) {
        const p = await person(role.toLowerCase(), role !== 'DEPARTMENT_OWNER');
        const membership = await seedMembership(owner(), tenant.id, p.userId, role);
        if (opts.auditScope) {
          await owner().membershipScope.create({
            data: {
              tenantId: tenant.id,
              membershipId: membership.id,
              scopeType: 'AUDIT',
              scopeValue: opts.auditScope,
            },
          });
        }
        expect((await selectTenant(p.browser, tenant.id)).status).toBe(200);
        return p;
      },
    };
  };
  return { person, plan, workspace, allModules: () => MODULES.map((m) => `module.${m}`) };
}

/** A synthetic APPROVED catalogue version, an assessment and one control per status. */
export async function seedAssessment(
  owner: OwnerClient,
  tenantId: string,
  userId: string,
  statuses: string[],
  controlOwner?: string,
) {
  const s = randomBytes(3).toString('hex');
  const framework = await owner.regulatoryFramework.create({
    data: { code: `TEST-FW-${s}`, name: 'Synthetic framework' },
  });
  const version = await owner.catalogueVersion.create({
    data: {
      frameworkId: framework.id,
      version: `0.0.${s}`,
      legalSourceNote: 'Synthetic test data. Not a legal source.',
    },
  });
  const defs: string[] = [];
  for (const [i] of statuses.entries()) {
    const d = await owner.controlDefinition.create({
      data: {
        catalogueVersionId: version.id,
        code: `TEST-CTL-${i + 1}`,
        title: `Synthetic control ${i + 1}`,
        description: 'Synthetic.',
        category: 'TEST_CATEGORY',
        evidenceCriteria: [],
        isMandatory: true,
        sortOrder: i,
      },
    });
    defs.push(d.id);
  }
  await owner.catalogueVersion.update({
    where: { id: version.id },
    data: { status: 'APPROVED', approvedById: userId, approvedAt: new Date() },
  });
  const assessment = await owner.assessment.create({
    data: {
      tenantId,
      catalogueVersionId: version.id,
      type: 'DPDP_READINESS',
      status: 'IN_PROGRESS',
      title: 'Synthetic assessment',
      startedById: userId,
    },
  });
  const controls: string[] = [];
  for (const [i, status] of statuses.entries()) {
    const c = await owner.control.create({
      data: {
        tenantId,
        assessmentId: assessment.id,
        controlDefinitionId: defs[i]!,
        applicability: 'APPLICABLE',
        // A control cannot be created VERIFIED (database guard): it is verified below, through review.
        status: (status === 'VERIFIED' ? 'IN_REVIEW' : status) as never,
        ...(controlOwner && i === 0 ? { ownerUserId: controlOwner } : {}),
      },
    });
    if (status === 'VERIFIED') {
      await seedVerifiedControl(owner, c.id, userId, {
        verifiedAt: new Date('2026-12-01T00:00:00.000Z'),
      });
    }
    controls.push(c.id);
  }
  return {
    assessmentId: assessment.id,
    controls,
    catalogue: `${framework.code} ${version.version}`,
  };
}
