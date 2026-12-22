/**
 * Script blocking and cookie deletion. ONLY explicitly configured things are touched:
 *  - scripts the publisher tagged  <script type="text/plain" data-dpdp-category="KEY" data-src="...">
 *  - scripts whose URL matches a configured SCRIPT tracker of a category that is not granted
 *  - cookies matching a configured COOKIE tracker of a category that is not granted
 * Scripts that already ran before the SDK loaded cannot be blocked.
 */
import { isReservedCookie, matchCookie, matchScript } from './match.js';
import { readCookies } from './storage.js';
import type { ConfigCategory } from './types.js';

type Win = Window & typeof globalThis;

export interface Blocker {
  /** Re-evaluate everything against the current decisions: activate, delete cookies. */
  sync(): void;
  destroy(): void;
}

const INERT = 'text/plain';

export function createBlocker(
  win: Win,
  categories: () => ConfigCategory[],
  isAllowed: (category: ConfigCategory) => boolean,
  nonce: string | undefined,
): Blocker {
  const doc = win.document;
  const byKey = (key: string | null) => categories().find((c) => c.key === key);
  /** The not-yet-granted category whose SCRIPT tracker matches this URL, if any. */
  const blockedBy = (src: string): ConfigCategory | null => {
    for (const c of categories()) {
      if (isAllowed(c)) continue;
      for (const t of c.trackers) {
        if (t.type === 'SCRIPT' && matchScript(t.pattern, src, win.location.href)) return c;
      }
    }
    return null;
  };

  /** Turns a script element into an inert, tagged one that sync() can activate later. */
  const neutralise = (el: HTMLScriptElement, src: string, category: ConfigCategory) => {
    el.setAttribute('type', INERT);
    el.setAttribute('data-dpdp-category', category.key);
    el.setAttribute('data-src', src);
  };

  const activate = (el: HTMLScriptElement) => {
    const live = doc.createElement('script');
    live.setAttribute('data-dpdp-activated', '');
    for (const a of Array.from(el.attributes)) {
      if (a.name === 'type' || a.name === 'data-dpdp-category' || a.name === 'data-src') continue;
      live.setAttribute(a.name, a.value);
    }
    const realType = el.getAttribute('data-type');
    if (realType) live.setAttribute('type', realType);
    const src = el.getAttribute('data-src');
    if (src) live.setAttribute('src', src);
    else live.text = el.text;
    const n = el.nonce || el.getAttribute('nonce') || nonce;
    if (n) {
      live.setAttribute('nonce', n);
      live.nonce = n;
    }
    el.replaceWith(live);
  };

  const activateTagged = () => {
    for (const el of Array.from(
      doc.querySelectorAll<HTMLScriptElement>(`script[type="${INERT}"][data-dpdp-category]`),
    )) {
      const category = byKey(el.getAttribute('data-dpdp-category'));
      // An unknown category key is never activated.
      if (category && isAllowed(category)) activate(el);
    }
  };

  /** Deletes first-party cookies of configured trackers whose category is not granted. */
  const deleteCookies = () => {
    const protectedBy = categories()
      .filter((c) => c.essential)
      .flatMap((c) => c.trackers.filter((t) => t.type === 'COOKIE').map((t) => t.pattern));
    const names = readCookies(win);
    if (names.length === 0) return;
    const host = win.location.hostname;
    const labels = host.split('.');
    // The current host and each parent down to two labels (never a bare TLD or a single label).
    const domains: (string | null)[] = [null];
    if (!/^[\d.]+$/.test(host) && labels.length > 1) {
      for (let i = 0; i <= labels.length - 2; i++) domains.push(labels.slice(i).join('.'));
    }
    for (const c of categories()) {
      if (c.essential || isAllowed(c)) continue;
      for (const t of c.trackers) {
        if (t.type !== 'COOKIE') continue;
        for (const name of names) {
          if (!matchCookie(t.pattern, name) || isReservedCookie(name)) continue;
          if (protectedBy.some((p) => matchCookie(p, name))) continue;
          for (const d of domains) {
            doc.cookie = `${name}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/${d ? `; Domain=${d}` : ''}`;
          }
        }
      }
    }
  };

  // --- Guard: scripts created by page code (el.src = url / setAttribute('src', url)) are caught
  // BEFORE they are inserted, so the browser never starts the fetch. The MutationObserver below is
  // the fallback for anything that still gets through.
  const proto = win.HTMLScriptElement.prototype;
  const srcDesc = Object.getOwnPropertyDescriptor(proto, 'src');
  const origSetAttribute = proto.setAttribute;
  const hadOwnSetAttribute = Object.prototype.hasOwnProperty.call(proto, 'setAttribute');
  if (srcDesc && srcDesc.set) {
    Object.defineProperty(proto, 'src', {
      configurable: true,
      enumerable: srcDesc.enumerable,
      get: srcDesc.get,
      set(this: HTMLScriptElement, value: string) {
        const category = this.hasAttribute('data-dpdp-activated') ? null : blockedBy(String(value));
        if (category) neutralise(this, String(value), category);
        else srcDesc.set!.call(this, value);
      },
    });
  }
  proto.setAttribute = function (this: HTMLScriptElement, name: string, value: string) {
    if (String(name).toLowerCase() === 'src' && !this.hasAttribute('data-dpdp-activated')) {
      const category = blockedBy(String(value));
      if (category) return neutralise(this, String(value), category);
    }
    return origSetAttribute.call(this, name, value);
  };

  const observer = new win.MutationObserver((records) => {
    let tagged = false;
    for (const r of records) {
      r.addedNodes.forEach((node) => {
        if (node.nodeType !== 1) return;
        const el = node as Element;
        const scripts = el.tagName === 'SCRIPT' ? [el] : Array.from(el.querySelectorAll('script'));
        for (const s of scripts as HTMLScriptElement[]) {
          if (s.hasAttribute('data-dpdp-activated')) continue;
          if (s.getAttribute('type') === INERT) {
            tagged = true;
            continue;
          }
          const src = s.getAttribute('src');
          const category = src ? blockedBy(src) : null;
          if (!src || !category) continue;
          // Too late to stop a fetch the browser already started; replace the element so the
          // script is held back until the category is granted.
          const inert = doc.createElement('script');
          neutralise(inert, src, category);
          s.replaceWith(inert);
          tagged = true;
        }
      });
    }
    if (tagged) activateTagged();
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true });

  return {
    sync() {
      activateTagged();
      deleteCookies();
    },
    destroy() {
      observer.disconnect();
      if (srcDesc) Object.defineProperty(proto, 'src', srcDesc);
      if (hadOwnSetAttribute) proto.setAttribute = origSetAttribute;
      else delete (proto as { setAttribute?: unknown }).setAttribute;
    },
  };
}
