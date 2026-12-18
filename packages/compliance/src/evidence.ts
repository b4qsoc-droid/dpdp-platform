/**
 * Evidence port. D3 owns evidence (M29 submission, M38 review); the compliance service only asks
 * "which accepted, unexpired evidence is linked to these controls?" through this interface, so the two
 * modules can change independently.
 *
 *   InMemoryEvidencePort   tests and fixtures.
 *   createEvidenceLinksPort  the adapter the server uses today: a read-only query of `evidence_links` ->
 *                          `evidence`, implementing the rule written on the Evidence model ("evidence
 *                          counts towards VERIFIED only while ACCEPTED and not expired").
 *                          TODO(D3): replace or extend when M29/M38 land (review decisions, superseded
 *                          evidence, file scan status). Nothing here writes evidence.
 */
import type { TenantDb } from '@dpdp/database';

export interface EvidenceItem {
  evidenceId: string;
  /** Null when the evidence itself does not expire. */
  expiresAt: Date | null;
}

export interface EvidencePort {
  /** Evidence linked to each control that is accepted and not expired at `now`. Controls with none are absent. */
  validEvidence(
    db: TenantDb,
    tenantId: string,
    controlIds: readonly string[],
    now: Date,
  ): Promise<Map<string, EvidenceItem[]>>;
}

export class InMemoryEvidencePort implements EvidencePort {
  private readonly items = new Map<string, EvidenceItem[]>();
  private readonly key = (tenantId: string, controlId: string) => `${tenantId}:${controlId}`;

  link(tenantId: string, controlId: string, item: EvidenceItem): void {
    const k = this.key(tenantId, controlId);
    this.items.set(k, [...(this.items.get(k) ?? []), item]);
  }
  unlinkAll(tenantId: string, controlId: string): void {
    this.items.delete(this.key(tenantId, controlId));
  }
  clear(): void {
    this.items.clear();
  }

  validEvidence(
    _db: TenantDb,
    tenantId: string,
    controlIds: readonly string[],
    now: Date,
  ): Promise<Map<string, EvidenceItem[]>> {
    const out = new Map<string, EvidenceItem[]>();
    for (const id of controlIds) {
      const valid = (this.items.get(this.key(tenantId, id)) ?? []).filter(
        (e) => !e.expiresAt || e.expiresAt > now,
      );
      if (valid.length > 0) out.set(id, valid);
    }
    return Promise.resolve(out);
  }
}

export function createEvidenceLinksPort(): EvidencePort {
  return {
    async validEvidence(db, tenantId, controlIds, now) {
      const out = new Map<string, EvidenceItem[]>();
      if (controlIds.length === 0) return out;
      const links = await db.evidenceLink.findMany({
        where: {
          tenantId,
          controlId: { in: [...controlIds] },
          evidence: { status: 'ACCEPTED', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        },
        select: { controlId: true, evidenceId: true, evidence: { select: { expiresAt: true } } },
      });
      for (const link of links) {
        if (!link.controlId) continue;
        const list = out.get(link.controlId) ?? [];
        list.push({ evidenceId: link.evidenceId, expiresAt: link.evidence.expiresAt });
        out.set(link.controlId, list);
      }
      return out;
    },
  };
}
