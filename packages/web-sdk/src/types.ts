/** Shapes of GET /sdk/config and the consent receipt (docs/openapi.yaml: SdkConfig, ConsentReceipt). */
export type Decision = 'GRANTED' | 'DECLINED' | 'WITHDRAWN';

export interface ConfigPurpose {
  purpose_id: string;
  purpose_key: string;
  purpose_version_id: string;
  title: string;
  description?: string;
  required: boolean;
}

export interface ConfigTracker {
  type: string;
  pattern: string;
}

export interface ConfigCategory {
  key: string;
  name: string;
  description?: string;
  essential: boolean;
  purpose_id?: string | null;
  trackers: ConfigTracker[];
}

export interface SdkConfig {
  application_id: string;
  notice_version_id: string;
  title?: string;
  locale?: string;
  sdk_token?: string;
  sdk_token_expires_at?: string;
  notice_url?: string | null;
  cookie_categories?: ConfigCategory[];
  purposes: ConfigPurpose[];
}

export interface Receipt {
  receipt_id: string;
  subject_id: string;
  notice_version_id: string | null;
  recorded_at: string;
  decisions: { purpose_key: string; purpose_version: number; decision: Decision }[];
}

export type ConsentMap = Record<string, Decision>;

export interface SdkOptions {
  siteKey: string;
  /** Origin of the API, for example https://api.example.test. The SDK appends /api/v1. */
  apiBase: string;
  locale?: string;
  /** CSP nonce of the SDK's own script tag. Reused for the stylesheet fallback and activated scripts. */
  nonce?: string;
  /**
   * Signs a subject token for the logged-in subject (your backend, docs/integration/subject-token.md).
   * Needed to withdraw from the banner when the subject is identified; anonymous visitors need none.
   */
  subjectToken?: WithdrawOptions['subjectToken'];
  win?: Window & typeof globalThis;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** The token is single use: a string for one purpose, a function that fetches a new one otherwise. */
export interface WithdrawOptions {
  subjectToken?: string | (() => string | Promise<string>);
}

export interface DpdpApi {
  readonly version: string;
  identify(ref: string): Promise<void>;
  open(): Promise<void>;
  getConsent(): ConsentMap;
  /**
   * Anonymous visitors (the SDK's own random id) need no token. After identify() it needs a subject
   * token signed by YOUR backend (docs/integration/subject-token.md), here or in the SDK options.
   */
  withdraw(purposeKeys: string | string[], options?: WithdrawOptions): Promise<void>;
  /** Sets the token source used by the banner and by withdraw() calls that pass none (same as the subjectToken option). */
  setSubjectToken(source: WithdrawOptions['subjectToken']): void;
  on(event: 'change', fn: (consent: ConsentMap) => void): () => void;
}
