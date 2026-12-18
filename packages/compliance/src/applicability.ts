/**
 * Applicability rules: how questionnaire answers decide whether a control applies. Pure functions, no
 * database. A rule is catalogue content (docs/CATALOGUE_FORMAT.md); this file only evaluates it.
 *
 * Three-valued logic, so a missing answer can never be read as "no":
 *   true     the rule holds                       -> APPLICABLE
 *   false    the rule cannot hold                 -> NOT_APPLICABLE_PROPOSED (an approver must confirm)
 *   unknown  an answer the rule needs is missing  -> UNDETERMINED (the control stays UNKNOWN)
 */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface Condition {
  question: string;
  equals?: JsonValue;
  in?: JsonValue[];
  includes?: JsonValue;
}
export interface ApplicabilityRule {
  all_of?: Condition[];
  any_of?: Condition[];
}

export type Tri = 'true' | 'false' | 'unknown';
export type DerivedApplicability = 'APPLICABLE' | 'NOT_APPLICABLE_PROPOSED' | 'UNDETERMINED';

export function jsonEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => jsonEqual(v, b[i] as JsonValue));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && jsonEqual(a[k]!, b[k]!));
  }
  return false;
}

export function evalCondition(cond: Condition, answers: ReadonlyMap<string, JsonValue>): Tri {
  const answer = answers.get(cond.question);
  if (answer === undefined) return 'unknown';
  if (cond.equals !== undefined) return jsonEqual(answer, cond.equals) ? 'true' : 'false';
  if (cond.in !== undefined) return cond.in.some((v) => jsonEqual(answer, v)) ? 'true' : 'false';
  if (cond.includes !== undefined) {
    return Array.isArray(answer) && answer.some((v) => jsonEqual(v, cond.includes as JsonValue))
      ? 'true'
      : 'false';
  }
  return 'unknown'; // a malformed condition never decides anything (the importer rejects these)
}

/** AND: any false -> false, else any unknown -> unknown. OR: any true -> true, else any unknown -> unknown. */
export function evalRule(
  rule: ApplicabilityRule | null,
  answers: ReadonlyMap<string, JsonValue>,
): Tri {
  if (!rule) return 'true';
  const results: Tri[] = [];
  if (rule.all_of?.length) {
    const r = rule.all_of.map((c) => evalCondition(c, answers));
    results.push(r.includes('false') ? 'false' : r.includes('unknown') ? 'unknown' : 'true');
  }
  if (rule.any_of?.length) {
    const r = rule.any_of.map((c) => evalCondition(c, answers));
    results.push(r.includes('true') ? 'true' : r.includes('unknown') ? 'unknown' : 'false');
  }
  if (results.length === 0) return 'true';
  // When both are present both must hold.
  if (results.includes('false')) return 'false';
  if (results.includes('unknown')) return 'unknown';
  return 'true';
}

export function deriveApplicability(
  rule: ApplicabilityRule | null,
  answers: ReadonlyMap<string, JsonValue>,
): DerivedApplicability {
  switch (evalRule(rule, answers)) {
    case 'true':
      return 'APPLICABLE';
    case 'false':
      return 'NOT_APPLICABLE_PROPOSED';
    default:
      return 'UNDETERMINED';
  }
}

/** The question keys a rule reads (stored as ControlDefinition.conditionKeys). */
export function ruleQuestionKeys(rule: ApplicabilityRule | null): string[] {
  if (!rule) return [];
  return [...new Set([...(rule.all_of ?? []), ...(rule.any_of ?? [])].map((c) => c.question))];
}
