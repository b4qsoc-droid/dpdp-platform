import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ID, buttonByText, cookieNames, fakeApi, makeConfig, reset, start } from './support.js';

beforeEach(() => reset());
afterEach(() => vi.restoreAllMocks());

const NOTICE_1 = '0190d1c0-0000-7000-8000-0000000000b1';
const NOTICE_2 = '0190d1c0-0000-7000-8000-0000000000b2';
const ANALYTICS_JS = 'https://cdn.example.test/analytics/lib.js';

const tagged = (category: string, src: string, extra = '') =>
  `<script type="text/plain" data-dpdp-category="${category}" data-src="${src}" ${extra}></script>`;
const liveScripts = () =>
  Array.from(document.querySelectorAll('script[data-dpdp-activated]')) as HTMLScriptElement[];
const settle = (fn: () => void) => vi.waitFor(fn, { timeout: 2000 });
const rowBox = (label: string) =>
  Array.from(document.querySelectorAll('.dpdp-item'))
    .find((r) => (r.textContent ?? '').startsWith(label))!
    .querySelector('input') as HTMLInputElement;
const statusText = () => document.querySelector('[role=status]')!.textContent;
const errorBody = (code: string) => ({ error: { code, message: 'x', request_id: 'r' } });

describe('config request and subject', () => {
  it('sends the site key and an anonymous 128-bit subject ref, kept in dpdp_sid', async () => {
    const api = fakeApi();
    await start(api);
    const first = api.on('/sdk/config')[0]!;
    expect(first.headers['x-site-key']).toBe('sk_test_site');
    expect(first.headers['x-subject-ref']).toMatch(/^anon_[0-9a-f]{32}$/);
    expect(document.cookie).toContain(`dpdp_sid=${first.headers['x-subject-ref']}`);
    // A second page view in the same browser keeps the subject.
    await start(api);
    expect(api.on('/sdk/config')[1]!.headers['x-subject-ref']).toBe(first.headers['x-subject-ref']);
  });

  it('sets the cookie first-party, SameSite=Lax, Secure, one year', async () => {
    const writes: string[] = [];
    const { anonymousRef } = await import('../src/storage.js');
    const fakeDocument = {};
    Object.defineProperty(fakeDocument, 'cookie', {
      get: () => '',
      set: (v: string) => void writes.push(v),
    });
    const fakeWin = {
      document: fakeDocument,
      location: { protocol: 'https:', hostname: 'shop.example.test' },
      crypto: globalThis.crypto,
    };
    const ref = anonymousRef(fakeWin as never);
    expect(writes).toEqual([`dpdp_sid=${ref}; Max-Age=31536000; Path=/; SameSite=Lax; Secure`]);
  });

  it('uses the ref the page identified through window.dpdpQueue and the data-* attributes', async () => {
    vi.resetModules();
    // No categories: the bootstrap's blocker (which this test cannot destroy) stays inert.
    const api = fakeApi(() => makeConfig({ cookie_categories: [] }));
    vi.stubGlobal('fetch', api.fetch);
    document.head.innerHTML =
      '<script data-site-key="sk_q" data-api-base="https://api.example.test" data-locale="hi-IN"></script>';
    (window as unknown as { dpdpQueue: unknown[] }).dpdpQueue = [['identify', 'user_ref_77']];
    await import('../src/auto.js');
    const dpdp = (window as unknown as { dpdp: { version: string } }).dpdp;
    expect(dpdp.version).toBe('1.0.0');
    await vi.waitFor(() => expect(api.on('/sdk/config')).toHaveLength(1));
    const call = api.on('/sdk/config')[0]!;
    expect(call.headers['x-subject-ref']).toBe('user_ref_77');
    expect(call.headers['x-site-key']).toBe('sk_q');
    expect(call.path).toContain('locale=hi-IN');
    vi.unstubAllGlobals();
  });

  it('refuses to start without a site key or with a non-https api base', async () => {
    vi.resetModules();
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    document.head.innerHTML =
      '<script data-site-key="sk_q" data-api-base="http://api.example.test"></script>';
    await import('../src/auto.js');
    expect((window as unknown as { dpdp?: unknown }).dpdp).toBeUndefined();
    expect(err).toHaveBeenCalled();
  });

  it('rejects an email address as identify() ref', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const api = fakeApi();
    const sdk = await start(api);
    await sdk.api.identify('someone@example.test');
    expect(api.on('/sdk/config')).toHaveLength(1);
    expect(err).toHaveBeenCalled();
  });

  it('identify() after load re-binds the token to the new subject and drops the old choices', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
    await sdk.api.identify('user_ref_9');
    expect(api.on('/sdk/config')[1]!.headers['x-subject-ref']).toBe('user_ref_9');
    expect(sdk.api.getConsent()).toEqual({});
    expect((document.querySelector('.dpdp-banner') as HTMLElement).hidden).toBe(false);
  });
});

describe('banner and preference panel', () => {
  it('never pre-ticks an optional purpose or category; required ones are shown as required', async () => {
    await start(fakeApi());
    buttonByText('Customise').click();
    const rows = Array.from(document.querySelectorAll('.dpdp-item')).map((r) => ({
      text: r.textContent ?? '',
      box: r.querySelector('input') as HTMLInputElement,
    }));
    const by = (t: string) => rows.find((r) => r.text.includes(t))!;
    expect(by('Statistics').box.checked).toBe(false);
    expect(by('Marketing').box.checked).toBe(false);
    expect(by('Analytics').box.checked).toBe(false);
    expect(by('Service terms').box.checked).toBe(true);
    expect(by('Service terms').box.disabled).toBe(true);
    expect(by('Service terms').text).toContain('Required');
    expect(by('Strictly necessary').box.checked).toBe(true);
    expect(by('Strictly necessary').box.disabled).toBe(true);
    expect(by('Strictly necessary').text).toContain('Always active');
    // The only ticked, changeable box would be a pre-tick: there must be none.
    expect(rows.filter((r) => r.box.checked && !r.box.disabled)).toEqual([]);
  });

  it('gives Accept all and Reject all the same look and renders config text as text', async () => {
    const cfg = makeConfig({
      title: '<img src=x onerror=alert(1)>',
      notice_url: 'javascript:alert(1)',
    });
    cfg.purposes[1]!.title = '<b>bold</b>';
    await start(fakeApi(() => cfg));
    expect(buttonByText('Accept all').className).toBe(buttonByText('Reject all').className);
    expect(document.querySelector('.dpdp-root img, .dpdp-root b')).toBeNull();
    expect(document.querySelector('.dpdp-banner h2')!.textContent).toBe(
      '<img src=x onerror=alert(1)>',
    );
    expect(document.querySelector('.dpdp-root a')).toBeNull(); // javascript: is never linked
  });

  it('links the notice only over http(s), opening safely', async () => {
    await start(fakeApi(() => makeConfig({ notice_url: 'https://www.example.test/privacy' })));
    const link = document.querySelector('.dpdp-banner a') as HTMLAnchorElement;
    expect(link.href).toBe('https://www.example.test/privacy');
    expect(link.rel).toContain('noopener');
  });

  it('uses no style attributes (strict CSP) and has dialog semantics', async () => {
    await start(fakeApi());
    expect(document.querySelectorAll('[style]')).toHaveLength(0);
    expect(document.querySelector('.dpdp-banner')!.getAttribute('role')).toBe('dialog');
    buttonByText('Customise').click();
    const panel = document.querySelector('.dpdp-panel')!;
    expect(panel.getAttribute('role')).toBe('dialog');
    expect(panel.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(panel.getAttribute('aria-labelledby')!)!.textContent).toBe(
      'Our privacy notice',
    );
    expect(document.querySelector('[role=status]')!.getAttribute('aria-live')).toBe('polite');
  });

  it('falls back to a <style> element carrying the script nonce when constructed sheets are missing', async () => {
    Object.defineProperty(document, 'adoptedStyleSheets', { value: undefined, configurable: true });
    await start(fakeApi(), { nonce: 'abc123' });
    expect(document.head.querySelector('style')?.getAttribute('nonce')).toBe('abc123');
    delete (document as { adoptedStyleSheets?: unknown }).adoptedStyleSheets;
  });

  it('traps focus in the panel, closes on Escape and restores focus', async () => {
    await start(fakeApi());
    const opener = buttonByText('Customise');
    opener.focus();
    opener.click();
    const panel = document.querySelector('.dpdp-panel') as HTMLElement;
    expect(document.activeElement).toBe(panel);
    const focusable = Array.from(
      panel.querySelectorAll<HTMLElement>('button,input,a[href]'),
    ).filter((n) => !n.hasAttribute('disabled'));
    const last = focusable[focusable.length - 1]!;
    last.focus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    last.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(focusable[0]);
    const back = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    focusable[0]!.dispatchEvent(back);
    expect(document.activeElement).toBe(last);
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect((document.querySelector('.dpdp-overlay') as HTMLElement).hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it('shows nothing when the notice lists no purposes', async () => {
    await start(fakeApi(() => makeConfig({ purposes: [] })));
    expect(document.querySelector('.dpdp-root')).toBeNull();
  });
});

describe('submitting a decision', () => {
  it('posts sdk_token, nonce, occurred_at and one decision per purpose; stores the receipt', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    const events: unknown[] = [];
    sdk.api.on('change', (c) => events.push(c));
    const dom = vi.fn();
    document.addEventListener('dpdp:consent-change', dom);
    buttonByText('Reject all').click();
    await settle(() => expect(api.on('/consent/events')).toHaveLength(1));
    const call = api.on('/consent/events')[0]!;
    expect(call.headers['x-site-key']).toBe('sk_test_site');
    expect(call.headers['idempotency-key']).toMatch(/^[0-9a-f]{32}$/);
    expect(call.body).toMatchObject({
      sdk_token: 'token-1',
      subject_ref: expect.stringMatching(/^anon_/) as string,
    });
    expect(call.body!.nonce).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(Date.parse(call.body!.occurred_at as string)).not.toBeNaN();
    // Required purpose granted, every optional one declined.
    expect(call.body!.decisions).toEqual([
      { purpose_version_id: 'pv-terms', decision: 'GRANTED' },
      { purpose_version_id: 'pv-analytics', decision: 'DECLINED' },
      { purpose_version_id: 'pv-marketing', decision: 'DECLINED' },
    ]);
    await settle(() => expect(events).toHaveLength(1));
    expect(sdk.api.getConsent()).toEqual({
      terms: 'GRANTED',
      analytics_use: 'DECLINED',
      marketing_use: 'DECLINED',
    });
    expect(dom).toHaveBeenCalledTimes(1);
    const raw = localStorage.getItem('dpdp_consent')!;
    expect(JSON.parse(raw)).toMatchObject({
      v: 1,
      receipt_id: '0190d1c0-0000-7000-8000-0000000000c1',
      decisions: sdk.api.getConsent(),
    });
    // No subject ref or other identifier is kept in local storage.
    expect(raw).not.toContain(api.on('/sdk/config')[0]!.headers['x-subject-ref']);
    expect((document.querySelector('.dpdp-root') as HTMLElement).hidden).toBe(true);
  });

  it('retries network errors and 5xx with the SAME idempotency key and nonce', async () => {
    const api = fakeApi();
    api.script(
      'POST /consent/events',
      new TypeError('network down'),
      api.json(503, errorBody('unavailable')),
      api.json(502, {}),
    );
    const sdk = await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(api.on('/consent/events')).toHaveLength(4));
    const calls = api.on('/consent/events');
    expect(new Set(calls.map((c) => c.headers['idempotency-key'])).size).toBe(1);
    expect(new Set(calls.map((c) => c.body!.nonce)).size).toBe(1);
    expect(new Set(calls.map((c) => JSON.stringify(c.body))).size).toBe(1);
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
  });

  it('gives up after 3 retries and activates nothing', async () => {
    const api = fakeApi();
    const bad = () => api.json(500, {});
    api.script('POST /consent/events', bad, bad, bad, bad, bad);
    document.body.innerHTML = tagged('analytics', ANALYTICS_JS);
    const sdk = await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(statusText()).toContain('could not be saved'));
    expect(api.on('/consent/events')).toHaveLength(4);
    expect(sdk.api.getConsent()).toEqual({});
    expect(liveScripts()).toHaveLength(0);
    expect(localStorage.getItem('dpdp_consent')).toBeNull();
  });

  it('does not retry a 4xx', async () => {
    const api = fakeApi();
    api.script('POST /consent/events', api.json(400, errorBody('invalid_body')));
    await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(statusText()).toContain('could not be saved'));
    expect(api.on('/consent/events')).toHaveLength(1);
  });

  it('refreshes a token that is about to expire before posting', async () => {
    const api = fakeApi(() =>
      makeConfig({ sdk_token_expires_at: new Date(Date.now() + 5_000).toISOString() }),
    );
    await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(api.on('/consent/events')).toHaveLength(1));
    expect(api.on('/sdk/config')).toHaveLength(2);
  });

  it('after a 401 refreshes the token and retries with the same idempotency key and nonce', async () => {
    const api = fakeApi();
    api.script('POST /consent/events', api.json(401, errorBody('unauthenticated')));
    await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(api.on('/consent/events')).toHaveLength(2));
    const [first, second] = api.on('/consent/events');
    expect(second!.headers['idempotency-key']).toBe(first!.headers['idempotency-key']);
    expect(second!.body!.nonce).toBe(first!.body!.nonce);
    expect(api.on('/sdk/config')).toHaveLength(2);
  });

  it('asks for a fresh choice if the published notice changed while the page was open', async () => {
    let notice = NOTICE_1;
    const api = fakeApi(() =>
      makeConfig({
        notice_version_id: notice,
        sdk_token_expires_at: new Date(Date.now() + 5_000).toISOString(),
      }),
    );
    await start(api);
    notice = NOTICE_2;
    buttonByText('Accept all').click();
    await settle(() => expect(statusText()).toContain('notice has changed'));
    expect(api.on('/consent/events')).toHaveLength(0);
  });
});

describe('script blocking', () => {
  it('keeps tagged scripts inert until their category is granted, then activates them', async () => {
    document.body.innerHTML =
      tagged('analytics', ANALYTICS_JS, 'nonce="n0nce" async') +
      '<script type="text/plain" data-dpdp-category="marketing">window.__m = 1</script>' +
      tagged('strictly_necessary', '/essential.js');
    await start(fakeApi());
    // Before any choice only the essential script is live.
    expect(liveScripts().map((s) => s.getAttribute('src'))).toEqual(['/essential.js']);
    expect(document.querySelectorAll('script[type="text/plain"]')).toHaveLength(2);

    // Grant analytics only: Customise, tick it, Save.
    buttonByText('Customise').click();
    rowBox('Statistics').click();
    buttonByText('Save my choices').click();
    await settle(() => expect(liveScripts()).toHaveLength(2));
    const live = liveScripts().find((s) => (s.getAttribute('src') ?? '').includes('analytics'))!;
    expect(live.getAttribute('src')).toBe(ANALYTICS_JS);
    expect(live.hasAttribute('type')).toBe(false);
    expect(live.hasAttribute('data-src')).toBe(false);
    expect(live.getAttribute('nonce')).toBe('n0nce');
    expect(live.hasAttribute('async')).toBe(true);
    // Marketing stays blocked.
    const marketing = document.querySelector('script[data-dpdp-category="marketing"]')!;
    expect(marketing.getAttribute('type')).toBe('text/plain');
    expect((window as unknown as { __m?: number }).__m).toBeUndefined();
  });

  it('activates inline tagged scripts after a grant, copying the code and the SDK nonce', async () => {
    document.body.innerHTML =
      '<script type="text/plain" data-dpdp-category="analytics">/* inline code */</script>';
    await start(fakeApi(), { nonce: 'sdk-nonce' });
    buttonByText('Accept all').click();
    await settle(() => expect(liveScripts()).toHaveLength(1));
    expect(liveScripts()[0]!.text).toBe('/* inline code */');
    expect(liveScripts()[0]!.getAttribute('nonce')).toBe('sdk-nonce');
  });

  it('never activates a script tagged with a category the config does not know', async () => {
    document.body.innerHTML = tagged('made_up', 'https://cdn.example.test/x.js');
    const sdk = await start(fakeApi());
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
    expect(liveScripts()).toHaveLength(0);
  });

  it('neutralises a configured script given a src by page code, before it is inserted', async () => {
    await start(fakeApi());
    const s = document.createElement('script');
    s.src = `${ANALYTICS_JS}?v=3`;
    document.head.append(s);
    expect(s.getAttribute('type')).toBe('text/plain');
    expect(s.hasAttribute('src')).toBe(false);
    expect(s.getAttribute('data-src')).toBe(`${ANALYTICS_JS}?v=3`);
    const t = document.createElement('script');
    t.setAttribute('src', 'https://pixel.example.test/p.js');
    expect(t.getAttribute('type')).toBe('text/plain');
    // Not configured: untouched.
    const u = document.createElement('script');
    u.src = 'https://other.example.test/lib.js';
    expect(u.getAttribute('src')).toBe('https://other.example.test/lib.js');
    // A look-alike host is not a match.
    const v = document.createElement('script');
    v.src = 'https://cdn.example.test.evil.test/analytics/lib.js';
    expect(v.getAttribute('type')).toBeNull();
  });

  it('MutationObserver blocks a configured script that still reaches the DOM; it runs after grant', async () => {
    await start(fakeApi());
    const s = document.createElement('script');
    // Bypass the pre-insertion guard to stand for a script the guard never saw.
    Element.prototype.setAttribute.call(s, 'src', 'https://pixel.example.test/pixel.js');
    document.body.append(s);
    await settle(() => expect(s.isConnected).toBe(false));
    const inert = document.querySelector('script[data-dpdp-category="marketing"]')!;
    expect(inert.getAttribute('type')).toBe('text/plain');
    expect(inert.getAttribute('data-src')).toBe('https://pixel.example.test/pixel.js');
    expect(liveScripts()).toHaveLength(0);

    buttonByText('Accept all').click();
    await settle(() => expect(liveScripts()).toHaveLength(1));
    expect(liveScripts()[0]!.getAttribute('src')).toBe('https://pixel.example.test/pixel.js');
    // Once granted, later scripts of the category are left alone.
    const later = document.createElement('script');
    later.src = 'https://pixel.example.test/later.js';
    expect(later.getAttribute('src')).toBe('https://pixel.example.test/later.js');
  });

  it('never touches an unconfigured script', async () => {
    await start(fakeApi());
    const s = document.createElement('script');
    Element.prototype.setAttribute.call(s, 'src', 'https://www.example.test/app.js');
    document.body.append(s);
    await new Promise((r) => setTimeout(r, 20));
    expect(s.isConnected).toBe(true);
    expect(s.getAttribute('type')).toBeNull();
  });

  it('puts the page prototype back on destroy', async () => {
    const before = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
    const sdk = await start(fakeApi());
    expect(Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src')!.set).not.toBe(
      before!.set,
    );
    sdk.destroy();
    expect(Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src')!.set).toBe(
      before!.set,
    );
  });
});

describe('cookie deletion', () => {
  const seed = () => {
    for (const c of [
      '_test_analytics',
      '_test_analytics_id',
      '_test_marketing',
      'session_id',
      'unrelated',
      'site_pref',
    ]) {
      document.cookie = `${c}=1; Path=/`;
    }
  };

  it('reject all deletes configured cookies only; essential, reserved and unrelated ones stay', async () => {
    seed();
    await start(fakeApi());
    // Nothing is granted yet, so configured cookies are already gone at load.
    expect(cookieNames()).toEqual(['dpdp_sid', 'session_id', 'unrelated']);
    seed();
    expect(cookieNames()).toContain('_test_analytics');
    buttonByText('Reject all').click();
    // "s*" (analytics) would match session_id and site_pref: session_id is protected because the
    // essential category lists it; site_pref is removed; dpdp_sid is never removed.
    await settle(() => expect(cookieNames()).toEqual(['dpdp_sid', 'session_id', 'unrelated']));
  });

  it("keeps a category's cookies while granted and deletes them again on withdrawal", async () => {
    const sdk = await start(fakeApi());
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().marketing_use).toBe('GRANTED'));
    seed();
    await sdk.api.withdraw('analytics_use', { subjectToken: 'st-1' });
    expect(cookieNames()).not.toContain('_test_analytics');
    expect(cookieNames()).not.toContain('_test_analytics_id');
    expect(cookieNames()).toContain('_test_marketing');
    expect(cookieNames()).toContain('dpdp_sid');
    expect(cookieNames()).toContain('session_id');
  });
});

describe('stored consent, withdraw and the public API', () => {
  it('restores a saved choice on the next page view without showing the banner', async () => {
    document.body.innerHTML = tagged('analytics', ANALYTICS_JS);
    const api = fakeApi();
    let sdk = await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(liveScripts()).toHaveLength(1));
    sdk.destroy();
    document.body.replaceChildren();
    document.body.innerHTML = tagged('analytics', ANALYTICS_JS);
    sdk = await start(api);
    expect(liveScripts()).toHaveLength(1);
    expect((document.querySelector('.dpdp-root') as HTMLElement).hidden).toBe(true);
    expect(sdk.api.getConsent().analytics_use).toBe('GRANTED');
    // Re-opened, the panel shows what is recorded.
    await sdk.api.open();
    expect(rowBox('Statistics').checked).toBe(true);
    expect(rowBox('Marketing').checked).toBe(true);
  });

  it('shows the banner again, and blocks, when the notice version changed since the saved choice', async () => {
    localStorage.setItem(
      'dpdp_consent',
      JSON.stringify({
        v: 1,
        receipt_id: 'r',
        notice_version_id: 'an-older-notice',
        fp: 'x',
        saved_at: new Date().toISOString(),
        decisions: { analytics_use: 'GRANTED' },
      }),
    );
    document.body.innerHTML = tagged('analytics', ANALYTICS_JS);
    const sdk = await start(fakeApi());
    expect(sdk.api.getConsent()).toEqual({});
    expect((document.querySelector('.dpdp-banner') as HTMLElement).hidden).toBe(false);
    expect(liveScripts()).toHaveLength(0);
  });

  it('withdraw() posts the purpose id with the token, updates state and fires change', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
    const seen: unknown[] = [];
    sdk.api.on('change', (c) => seen.push(c));
    const dom = vi.fn();
    document.addEventListener('dpdp:consent-change', dom);
    await sdk.api.withdraw('analytics_use', { subjectToken: 'st-1' });
    const call = api.on('/consent/withdraw')[0]!;
    expect(call.body).toEqual({ purpose_id: ID.analytics, sdk_token: 'token-1' });
    expect(call.headers['idempotency-key']).toMatch(/^[0-9a-f]{32}$/);
    expect(call.headers['x-subject-token']).toBe('st-1');
    expect(call.headers['x-subject-ref']).toMatch(/^anon_/);
    expect(sdk.api.getConsent().analytics_use).toBe('WITHDRAWN');
    expect(seen).toHaveLength(1);
    expect(dom).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem('dpdp_consent')!).decisions.analytics_use).toBe(
      'WITHDRAWN',
    );
    await expect(sdk.api.withdraw('nope', { subjectToken: 'st-1' })).rejects.toThrow(
      /unknown purpose/,
    );
  });

  it('withdraw() needs no token for an anonymous visitor, but an identified subject needs one', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
    await sdk.api.withdraw('analytics_use');
    const anon = api.on('/consent/withdraw')[0]!;
    expect(anon.headers['x-subject-token']).toBeUndefined();
    expect(anon.headers['x-subject-ref']).toMatch(/^anon_[0-9a-f]{32}$/);
    expect((anon.body as { subject_ref: string }).subject_ref).toBe(anon.headers['x-subject-ref']);

    await sdk.api.identify('user_ref_9');
    await expect(sdk.api.withdraw('analytics_use', {})).rejects.toThrow(/subjectToken/);
    await expect(
      sdk.api.withdraw(['analytics_use', 'marketing_use'], { subjectToken: 'st-1' }),
    ).rejects.toThrow(/single use/);
    expect(api.on('/consent/withdraw')).toHaveLength(1);
  });

  it('setSubjectToken() gives the banner and withdraw() a token source after start-up', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    await sdk.api.identify('user_ref_9');
    sdk.api.setSubjectToken(() => 'st-late');
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
    await sdk.api.withdraw('analytics_use');
    expect(api.on('/consent/withdraw')[0]!.headers['x-subject-token']).toBe('st-late');
  });

  it('refuses identify() refs that start with the reserved anon_ prefix', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const api = fakeApi();
    const sdk = await start(api);
    await sdk.api.identify('anon_00000000000000000000000000000000');
    await sdk.api.identify('anon_user');
    expect(api.on('/sdk/config')).toHaveLength(1);
    expect(err).toHaveBeenCalledTimes(2);
  });

  async function untickStatistics(sdk: Awaited<ReturnType<typeof start>>) {
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
    await sdk.api.open();
    rowBox('Statistics').click();
    buttonByText('Save my choices').click();
  }

  it('banner untick-and-save withdraws a granted purpose; an anonymous visitor needs no token', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    await untickStatistics(sdk);
    await settle(() => expect(api.on('/consent/withdraw')).toHaveLength(1));
    const w = api.on('/consent/withdraw');
    expect(w).toHaveLength(1);
    expect(w[0]!.body).toEqual({
      purpose_id: ID.analytics,
      sdk_token: 'token-1',
      subject_ref: w[0]!.headers['x-subject-ref'],
    });
    expect(w[0]!.headers['x-subject-token']).toBeUndefined();
    // The withdrawn purpose is not also sent as a decline.
    const declined = api
      .on('/consent/events')
      .flatMap((c) => (c.body as { decisions: { decision: string }[] }).decisions)
      .filter((d) => d.decision === 'DECLINED');
    expect(declined).toHaveLength(0);
  });

  it('banner untick-and-save for an identified subject without a subjectToken option says so and sends nothing', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    await sdk.api.identify('user_ref_9');
    await untickStatistics(sdk);
    await settle(() => expect(statusText()).toMatch(/sign in/));
    expect(api.on('/consent/withdraw')).toHaveLength(0);
    // Nothing is sent, and the page stays blocked for that purpose.
    expect(sdk.api.getConsent().analytics_use).toBe('DECLINED');
  });

  it('banner untick-and-save for an identified subject sends the token from the subjectToken option', async () => {
    const api = fakeApi();
    const sdk = await start(api, { subjectToken: () => 'st-9' });
    await sdk.api.identify('user_ref_9');
    await untickStatistics(sdk);
    await settle(() => expect(api.on('/consent/withdraw')).toHaveLength(1));
    expect(api.on('/consent/withdraw')[0]!.headers['x-subject-token']).toBe('st-9');
  });

  it('withdraw() with a token function asks for a fresh token per purpose and after a replay', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
    let n = 0;
    api.script('POST /consent/withdraw', () =>
      api.json(401, { error: { code: 'subject_token_replayed' } }),
    );
    await sdk.api.withdraw('analytics_use', { subjectToken: () => `st-${++n}` });
    const calls = api.on('/consent/withdraw');
    expect(calls.map((c) => c.headers['x-subject-token'])).toEqual(['st-1', 'st-2']);
    expect(calls[1]!.headers['idempotency-key']).toBe(calls[0]!.headers['idempotency-key']);
  });

  it('withdraw() stays blocked locally if it cannot be recorded, and reports the failure', async () => {
    const api = fakeApi();
    const sdk = await start(api);
    buttonByText('Accept all').click();
    await settle(() => expect(sdk.api.getConsent().analytics_use).toBe('GRANTED'));
    const bad = () => api.json(500, {});
    api.script('POST /consent/withdraw', bad, bad, bad, bad);
    await expect(sdk.api.withdraw('analytics_use', { subjectToken: 'st-1' })).rejects.toThrow();
    expect(sdk.api.getConsent().analytics_use).toBe('WITHDRAWN');
  });

  it('on() returns an unsubscribe function; only "change" exists', async () => {
    const sdk = await start(fakeApi());
    const fn = vi.fn();
    const off = sdk.api.on('change', fn);
    off();
    buttonByText('Reject all').click();
    await settle(() => expect(sdk.api.getConsent().terms).toBe('GRANTED'));
    expect(fn).not.toHaveBeenCalled();
    expect(() => sdk.api.on('other' as 'change', fn)).toThrow();
  });

  it('any element with data-dpdp-open re-opens the panel', async () => {
    document.body.innerHTML =
      '<a href="#" data-dpdp-open><span id="inner">Cookie settings</span></a>';
    await start(fakeApi());
    (document.getElementById('inner') as HTMLElement).click();
    expect((document.querySelector('.dpdp-overlay') as HTMLElement).hidden).toBe(false);
  });

  it('leaves everything blocked and shows nothing when the config cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    document.body.innerHTML = tagged('analytics', ANALYTICS_JS);
    const api = fakeApi();
    api.script('GET /sdk/config', api.json(403, errorBody('origin_not_verified')));
    await start(api);
    expect(document.querySelector('.dpdp-root')).toBeNull();
    expect(liveScripts()).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
  });
});
