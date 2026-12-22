import { ApiError, defaultSleep, request } from './api.js';
import { createBlocker, type Blocker } from './block.js';
import { randomHex } from './random.js';
import { ANONYMOUS_REF, anonymousRef, fingerprint, loadStored, saveStored } from './storage.js';
import { LABELS, mountUi, type Ui } from './ui.js';
import type {
  ConfigCategory,
  ConsentMap,
  Decision,
  DpdpApi,
  Receipt,
  SdkConfig,
  SdkOptions,
  WithdrawOptions,
} from './types.js';
import { VERSION } from './version.js';

export interface Sdk {
  api: DpdpApi;
  /** Resolves when the config is loaded and the banner (if needed) is shown. Never rejects. */
  ready: Promise<void>;
  destroy(): void;
}

/** The anon_ prefix is reserved for the SDK's own anonymous ids; the server refuses it otherwise. */
const RESERVED_PREFIX = 'anon_';
const EMAIL_LIKE = /^\S+@\S+\.\S+$/;
/** Refresh the token when it has less than this long left. */
const TOKEN_SLACK_MS = 30_000;

export function createSdk(options: SdkOptions): Sdk {
  const win = options.win ?? (window as Window & typeof globalThis);
  const doFetch = options.fetch ?? win.fetch.bind(win);
  const sleep = options.sleep ?? defaultSleep;
  const base = `${options.apiBase.replace(/\/+$/, '')}/api/v1`;

  let config: SdkConfig | null = null;
  let ref = '';
  let identifiedRef = '';
  let decisions: ConsentMap = {};
  let ui: Ui | null = null;
  let blocker: Blocker | null = null;
  let destroyed = false;
  let tokenSource = options.subjectToken;
  /** Purposes the page already stopped but whose withdrawal is not recorded yet (so a retry withdraws again). */
  const unrecorded = new Set<string>();
  const listeners = new Set<(c: ConsentMap) => void>();

  const categories = (): ConfigCategory[] => config?.cookie_categories ?? [];
  const decisionOf = (purposeId: string | null | undefined) => {
    const p = config?.purposes.find((x) => x.purpose_id === purposeId);
    return p ? decisions[p.purpose_key] : undefined;
  };
  /** Essential, or its purpose is GRANTED. Unknown or declined means blocked. */
  const isAllowed = (c: ConfigCategory) => c.essential || decisionOf(c.purpose_id) === 'GRANTED';

  const siteHeaders = (): Record<string, string> => ({
    'x-site-key': options.siteKey,
    'x-subject-ref': ref,
  });

  async function loadConfig(): Promise<void> {
    const q = options.locale ? `?locale=${encodeURIComponent(options.locale)}` : '';
    const res = await request(doFetch, sleep, `${base}/sdk/config${q}`, {
      method: 'GET',
      headers: siteHeaders(),
    });
    config = res.body as SdkConfig;
  }

  const tokenFresh = () =>
    !!config?.sdk_token &&
    (!config.sdk_token_expires_at ||
      Date.parse(config.sdk_token_expires_at) - Date.now() > TOKEN_SLACK_MS);

  /** Reloads the config when the token is about to expire. Returns false if the notice changed. */
  async function refreshToken(force = false): Promise<boolean> {
    if (!force && tokenFresh()) return true;
    const before = config?.notice_version_id;
    await loadConfig();
    return config?.notice_version_id === before;
  }

  function restore(): boolean {
    decisions = {};
    const s = loadStored(win);
    if (
      !s ||
      !config ||
      s.notice_version_id !== config.notice_version_id ||
      s.fp !== fingerprint(ref)
    ) {
      return false;
    }
    const known = new Set(config.purposes.map((p) => p.purpose_key));
    for (const [k, v] of Object.entries(s.decisions)) if (known.has(k)) decisions[k] = v;
    return Object.keys(decisions).length > 0;
  }

  function persist(receiptId: string) {
    if (!config) return;
    saveStored(win, {
      v: 1,
      receipt_id: receiptId,
      notice_version_id: config.notice_version_id,
      fp: fingerprint(ref),
      saved_at: new Date().toISOString(),
      decisions,
    });
  }

  function enforce() {
    blocker?.sync();
  }

  function emit() {
    const snapshot = { ...decisions };
    for (const fn of Array.from(listeners)) {
      try {
        fn({ ...snapshot });
      } catch (e) {
        console.error('dpdp: change listener failed', e);
      }
    }
    win.document.dispatchEvent(
      new win.CustomEvent('dpdp:consent-change', { detail: { consent: { ...snapshot } } }),
    );
  }

  function mount() {
    ui?.destroy();
    ui = null;
    if (!config || config.purposes.length === 0) return;
    ui = mountUi(
      win,
      config,
      () => decisions,
      {
        acceptAll: () =>
          void submit(Object.fromEntries(config!.purposes.map((p) => [p.purpose_key, 'GRANTED']))),
        // Required purposes cannot be declined (the server refuses it); everything optional is.
        rejectAll: () =>
          void submit(
            Object.fromEntries(
              config!.purposes.map((p) => [p.purpose_key, p.required ? 'GRANTED' : 'DECLINED']),
            ),
          ),
        save: (choice) => void submit(choice),
      },
      options.nonce,
    );
  }

  /** One banner submission: one POST /consent/events, retried with the same key and nonce. */
  async function submit(choice: Record<string, 'GRANTED' | 'DECLINED'>): Promise<void> {
    const cfg = config;
    if (!cfg || !ui) return;
    ui.setBusy(true);
    // Un-ticking something already granted is a withdrawal (its own receipt), not a new decline.
    const granted = Object.keys(choice).filter(
      (k) => choice[k] === 'DECLINED' && (decisions[k] === 'GRANTED' || unrecorded.has(k)),
    );
    // A decline is always safe to apply at once; a grant waits for the receipt.
    for (const [k, v] of Object.entries(choice)) if (v === 'DECLINED') decisions[k] = 'DECLINED';
    enforce();
    if (granted.length > 0) {
      try {
        checkWithdrawToken(granted.length, tokenSource);
      } catch {
        // Identified subject and no subjectToken configured: nothing is recorded. The decline stays in force.
        for (const k of granted) unrecorded.add(k);
        enforce();
        ui.setBusy(false);
        ui.setStatus(LABELS.needsSignIn);
        return;
      }
    }
    const idempotencyKey = randomHex(win, 16);
    const nonce = randomHex(win, 16);
    const occurredAt = new Date().toISOString();
    try {
      for (const k of granted) {
        try {
          await withdrawOne(k, tokenSource);
          delete choice[k];
        } catch (e) {
          // 409: the server holds no grant to withdraw, so the decline is recorded as a decline below.
          if (!(e instanceof ApiError) || e.status !== 409) throw e;
        }
      }
      if (Object.keys(choice).length === 0) {
        enforce();
        ui.hide();
        ui.setBusy(false);
        ui.setStatus('');
        emit();
        return;
      }
      if (!(await refreshToken())) return noticeChanged();
      const send = () =>
        request(doFetch, sleep, `${base}/consent/events`, {
          method: 'POST',
          headers: { ...siteHeaders(), 'idempotency-key': idempotencyKey },
          body: {
            subject_ref: ref,
            notice_version_id: config!.notice_version_id,
            occurred_at: occurredAt,
            sdk_token: config!.sdk_token,
            nonce,
            decisions: cfg.purposes
              .filter((p) => choice[p.purpose_key] !== undefined)
              .map((p) => ({
                purpose_version_id: p.purpose_version_id,
                decision: choice[p.purpose_key],
              })),
          },
        });
      let res;
      try {
        res = await send();
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 401) throw e;
        // Token expired between the check and the call: new token, same idempotency key and nonce.
        if (!(await refreshToken(true))) return noticeChanged();
        res = await send();
      }
      const receipt = res.body as Receipt;
      for (const d of receipt.decisions) decisions[d.purpose_key] = d.decision;
      persist(receipt.receipt_id);
      enforce();
      ui.hide();
      emit();
    } catch (e) {
      // Nothing was recorded. Declines applied above stay in force; no grant was applied.
      enforce();
      ui?.setBusy(false);
      ui?.setStatus(LABELS.failed);
      if (!(e instanceof ApiError)) console.error('dpdp: could not save consent', e);
      return;
    }
    ui?.setBusy(false);
    ui?.setStatus('');
  }

  function noticeChanged() {
    // The published notice moved on while the page was open: show the new one before recording anything.
    decisions = {};
    mount();
    ui?.showBanner();
    ui?.setStatus(LABELS.changed);
    ui?.setBusy(false);
  }

  async function withdraw(
    purposeKeys: string | string[],
    call: WithdrawOptions = {},
  ): Promise<void> {
    const keys = Array.isArray(purposeKeys) ? purposeKeys : [purposeKeys];
    const subjectToken = call.subjectToken ?? tokenSource;
    await ready;
    checkWithdrawToken(keys.length, subjectToken);
    for (const key of keys) await withdrawOne(key, subjectToken);
  }

  /**
   * An identified subject needs a short-lived, single-use token signed by the site's own backend
   * (docs/integration/subject-token.md): a string works once, a function fetches a fresh one each time.
   * An anonymous visitor (the SDK's random id) withdraws with the sdk_token alone.
   */
  function checkWithdrawToken(count: number, subjectToken: WithdrawOptions['subjectToken']) {
    if (!subjectToken) {
      if (ANONYMOUS_REF.test(ref)) return;
      throw new Error('dpdp: withdraw needs { subjectToken } signed by your backend');
    }
    if (typeof subjectToken === 'string' && count > 1) {
      throw new Error(
        'dpdp: a subject token is single use; pass a function to withdraw several purposes',
      );
    }
  }

  async function withdrawOne(
    purposeKey: string,
    subjectToken: WithdrawOptions['subjectToken'],
  ): Promise<void> {
    await ready;
    const purpose = config?.purposes.find((p) => p.purpose_key === purposeKey);
    if (!config || !purpose) throw new Error(`dpdp: unknown purpose "${purposeKey}"`);
    const previous = decisions[purposeKey];
    // Stop at once; the ledger entry follows. If it cannot be written the page stays blocked.
    decisions[purposeKey] = 'WITHDRAWN';
    unrecorded.add(purposeKey);
    enforce();
    const idempotencyKey = randomHex(win, 16);
    let token = typeof subjectToken === 'function' ? await subjectToken() : subjectToken;
    const tokenHeader = (): Record<string, string> => (token ? { 'x-subject-token': token } : {});
    const send = () =>
      request(doFetch, sleep, `${base}/consent/withdraw`, {
        method: 'POST',
        headers: {
          ...siteHeaders(),
          'idempotency-key': idempotencyKey,
          ...tokenHeader(),
        },
        // An anonymous visitor names itself (its random id); an identified one is named by the signed token.
        body: {
          purpose_id: purpose.purpose_id,
          sdk_token: config!.sdk_token,
          ...(token || !ANONYMOUS_REF.test(ref) ? {} : { subject_ref: ref }),
        },
      });
    try {
      await refreshToken();
      let res;
      try {
        res = await send();
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 401) throw e;
        if (e.code.startsWith('subject_token_')) {
          // A lost response used the token up: ask the backend for another and retry the same request.
          if (e.code !== 'subject_token_replayed' || typeof subjectToken !== 'function') throw e;
          token = await subjectToken();
        } else {
          await refreshToken(true);
        }
        res = await send();
      }
      persist((res.body as Receipt).receipt_id);
      unrecorded.delete(purposeKey);
    } catch (e) {
      // Nothing to withdraw (never granted): restore what the page knew.
      if (e instanceof ApiError && e.status === 409) {
        unrecorded.delete(purposeKey);
        if (previous) decisions[purposeKey] = previous;
        else delete decisions[purposeKey];
      }
      throw e;
    }
    emit();
  }

  /** Any element with a data-dpdp-open attribute re-opens the preference panel. */
  function onOpenClick(e: Event) {
    const t = e.target as Element | null;
    if (t && t.closest && t.closest('[data-dpdp-open]')) {
      e.preventDefault();
      ui?.openPanel();
    }
  }

  async function boot(): Promise<void> {
    try {
      ref = identifiedRef || anonymousRef(win);
      await loadConfig();
      if (destroyed || !config) return;
      const known = restore();
      blocker = createBlocker(win, categories, isAllowed, options.nonce);
      mount();
      enforce();
      if (!known) ui?.showBanner();
      win.document.addEventListener('click', onOpenClick);
    } catch (e) {
      // No config means no banner. Optional scripts stay blocked: blocking is the default state.
      console.warn(
        'dpdp: could not load the consent configuration',
        e instanceof ApiError ? e.code : e,
      );
    }
  }

  const ready: Promise<void> = Promise.resolve().then(boot);

  const api: DpdpApi = {
    version: VERSION,
    async identify(next: string) {
      if (
        typeof next !== 'string' ||
        next.length < 1 ||
        next.length > 256 ||
        next.startsWith(RESERVED_PREFIX) ||
        EMAIL_LIKE.test(next)
      ) {
        console.error(
          'dpdp: identify() needs an opaque pseudonymous reference (not an email address, not starting with anon_)',
        );
        return;
      }
      // Before the config loads this only sets the ref the first request uses; afterwards (or if
      // boot already chose another ref) it re-binds the token to the new subject.
      identifiedRef = next;
      await ready;
      if (!config || next === ref) return;
      ref = next;
      try {
        await loadConfig();
      } catch (e) {
        console.warn(
          'dpdp: could not reload the configuration',
          e instanceof ApiError ? e.code : e,
        );
        return;
      }
      const known = restore();
      mount();
      enforce();
      if (!known) ui?.showBanner();
      emit();
    },
    async open() {
      await ready;
      ui?.openPanel();
    },
    getConsent: () => ({ ...decisions }),
    withdraw,
    setSubjectToken(source) {
      tokenSource = source;
    },
    on(event, fn) {
      if (event !== 'change') throw new Error('dpdp: only the "change" event exists');
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };

  return {
    api,
    ready,
    destroy() {
      destroyed = true;
      win.document.removeEventListener('click', onOpenClick);
      ui?.destroy();
      blocker?.destroy();
      listeners.clear();
    },
  };
}

export type { Decision };
