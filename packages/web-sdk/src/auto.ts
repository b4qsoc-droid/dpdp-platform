/**
 * Entry of the IIFE bundle (dist/sdk.js):
 *   <script src="https://APP-HOST/sdk/v1/sdk.js" integrity="sha384-HASH" crossorigin="anonymous" data-site-key="PUBLIC_SITE_KEY"
 *           data-api-base="https://API-HOST" defer></script>
 * Reads its own data-* attributes, starts the SDK and exposes window.dpdp.
 */
import { createSdk } from './sdk.js';
import type { DpdpApi } from './types.js';

type Queue = unknown[][] & { push: (...items: unknown[][]) => number };
type W = Window & typeof globalThis & { dpdp?: DpdpApi; dpdpQueue?: Queue };

function findScript(doc: Document): HTMLScriptElement | null {
  const current = doc.currentScript as HTMLScriptElement | null;
  if (current && current.hasAttribute('data-site-key')) return current;
  return doc.querySelector<HTMLScriptElement>('script[data-site-key][data-api-base]');
}

/** https only, except localhost for development. */
function validApiBase(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost');
  } catch {
    return false;
  }
}

(function start(win: W) {
  if (win.dpdp) return; // loaded twice
  const script = findScript(win.document);
  const siteKey = script?.getAttribute('data-site-key');
  const apiBase = script?.getAttribute('data-api-base');
  if (!script || !siteKey || !apiBase || !validApiBase(apiBase)) {
    console.error('dpdp: data-site-key and data-api-base (https) are required on the script tag');
    return;
  }
  const sdk = createSdk({
    siteKey,
    apiBase,
    locale: script.getAttribute('data-locale') || undefined,
    nonce: script.nonce || undefined,
    win,
  });
  win.dpdp = sdk.api;

  // Calls queued before the script loaded: window.dpdpQueue.push(['identify', ref]).
  const run = (item: unknown[]) => {
    const [name, ...args] = item as [keyof DpdpApi & string, ...unknown[]];
    if (name === 'setSubjectToken') {
      sdk.api.setSubjectToken(args[0] as never);
    } else if (name === 'identify' || name === 'open' || name === 'withdraw') {
      (sdk.api[name] as (...a: unknown[]) => Promise<void>)(...args).catch((e) =>
        console.error('dpdp:', e),
      );
    } else if (name === 'on') {
      sdk.api.on(args[0] as 'change', args[1] as () => void);
    }
  };
  const queue = (win.dpdpQueue ?? []) as Queue;
  const early = Array.from(queue);
  // From now on, pushes run straight away.
  queue.push = (...items: unknown[][]) => {
    items.forEach(run);
    return items.length;
  };
  win.dpdpQueue = queue;
  // identify and the token source first, so the first request already carries the page's subject.
  early.filter((i) => i[0] === 'identify' || i[0] === 'setSubjectToken').forEach(run);
  early.filter((i) => i[0] !== 'identify' && i[0] !== 'setSubjectToken').forEach(run);
})(window as W);
