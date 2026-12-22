/**
 * Banner and preference panel. Everything is built with createElement/textContent: nothing from
 * the config is ever parsed as HTML. No style attributes are used, so a strict CSP without
 * 'unsafe-inline' for styles works: the stylesheet is a constructed stylesheet (not subject to
 * style-src) or, where unsupported, a <style> element carrying the script tag's nonce.
 */
import type { ConsentMap, SdkConfig } from './types.js';

type Win = Window & typeof globalThis;

export const LABELS = {
  intro: 'We ask for your choices before using optional cookies and processing your data.',
  notice: 'Read the full privacy notice',
  accept: 'Accept all',
  reject: 'Reject all',
  customise: 'Customise',
  save: 'Save my choices',
  close: 'Close',
  purposes: 'Purposes',
  cookies: 'Cookies and similar technologies',
  required: 'Required',
  always: 'Always active',
  unavailable: 'Not available for choice',
  saving: 'Saving your choice…',
  failed: 'Your choice could not be saved. Please try again.',
  needsSignIn: 'To withdraw a choice you gave earlier, please sign in and try again.',
  changed: 'The privacy notice has changed. Please review your choices.',
} as const;

const CSS = `
.dpdp-root{all:initial;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#111827}
.dpdp-root *{box-sizing:border-box}
.dpdp-banner{position:fixed;z-index:2147483000;left:16px;right:16px;bottom:16px;max-width:720px;margin:0 auto;padding:20px;background:#fff;border:1px solid #6b7280;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.25)}
.dpdp-overlay{position:fixed;z-index:2147483001;inset:0;background:rgba(17,24,39,.6);display:flex;align-items:center;justify-content:center;padding:16px}
.dpdp-panel{background:#fff;border-radius:12px;max-width:640px;width:100%;max-height:100%;overflow:auto;padding:20px;border:1px solid #6b7280}
.dpdp-root[hidden],.dpdp-banner[hidden],.dpdp-overlay[hidden]{display:none}
.dpdp-h{margin:0 0 8px;font-size:1.15rem;font-weight:700}
.dpdp-h2{margin:20px 0 8px;font-size:1rem;font-weight:700}
.dpdp-p{margin:0 0 12px}
.dpdp-link{color:#1d4ed8;text-decoration:underline}
.dpdp-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:16px}
.dpdp-btn{flex:1 1 140px;min-height:44px;padding:10px 16px;font:inherit;font-weight:600;color:#fff;background:#1f2937;border:2px solid #1f2937;border-radius:8px;cursor:pointer}
.dpdp-btn:hover{background:#111827}
.dpdp-btn[disabled]{opacity:.6;cursor:progress}
.dpdp-btn:focus-visible,.dpdp-link:focus-visible,.dpdp-check input:focus-visible,.dpdp-panel:focus-visible{outline:3px solid #2563eb;outline-offset:2px}
.dpdp-item{padding:12px 0;border-top:1px solid #e5e7eb}
.dpdp-check{display:flex;gap:12px;align-items:flex-start;font-weight:600;cursor:pointer}
.dpdp-check input{width:24px;height:24px;flex:none;margin:0}
.dpdp-desc{margin:4px 0 0 36px;font-size:.9rem;color:#374151}
.dpdp-tag{font-weight:400;color:#374151}
.dpdp-status{min-height:1.5em;margin:12px 0 0;color:#b91c1c}
@media (max-width:600px){.dpdp-banner{left:0;right:0;bottom:0;border-radius:12px 12px 0 0;max-height:90vh;overflow:auto}.dpdp-overlay{padding:0;align-items:flex-end}.dpdp-panel{border-radius:12px 12px 0 0;max-height:92vh}}
@media (prefers-reduced-motion:no-preference){.dpdp-banner{transition:opacity .15s}}
`;

export interface UiHandlers {
  acceptAll(): void;
  rejectAll(): void;
  save(choice: Record<string, 'GRANTED' | 'DECLINED'>): void;
}

export interface Ui {
  showBanner(): void;
  openPanel(): void;
  hide(): void;
  setBusy(busy: boolean): void;
  setStatus(message: string): void;
  destroy(): void;
}

function injectStyles(win: Win, nonce: string | undefined): () => void {
  const doc = win.document;
  const adopted = (doc as Document & { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets;
  const Sheet = win.CSSStyleSheet as typeof CSSStyleSheet | undefined;
  if (adopted && Sheet && typeof Sheet.prototype.replaceSync === 'function') {
    try {
      const sheet = new Sheet();
      sheet.replaceSync(CSS);
      (doc as Document & { adoptedStyleSheets: CSSStyleSheet[] }).adoptedStyleSheets = [
        ...adopted,
        sheet,
      ];
      return () => {
        (doc as Document & { adoptedStyleSheets: CSSStyleSheet[] }).adoptedStyleSheets = (
          doc as Document & { adoptedStyleSheets: CSSStyleSheet[] }
        ).adoptedStyleSheets.filter((s) => s !== sheet);
      };
    } catch {
      /* fall through to the <style> element */
    }
  }
  const style = doc.createElement('style');
  if (nonce) style.setAttribute('nonce', nonce);
  style.textContent = CSS;
  doc.head.appendChild(style);
  return () => style.remove();
}

/** Only http(s) links are rendered: never javascript: or data: from a config value. */
function safeHref(win: Win, value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value, win.location.href);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function mountUi(
  win: Win,
  config: SdkConfig,
  current: () => ConsentMap,
  handlers: UiHandlers,
  nonce: string | undefined,
): Ui {
  const doc = win.document;
  const removeStyles = injectStyles(win, nonce);
  const uid = `dpdp-${Math.random().toString(36).slice(2, 8)}`;
  const root = el(doc, 'div', 'dpdp-root');
  root.setAttribute('data-dpdp-root', '');
  root.hidden = true;

  const title = config.title || 'Privacy choices';
  const noticeHref = safeHref(win, config.notice_url);
  const buttons: HTMLButtonElement[] = [];
  const button = (label: string, onClick: () => void) => {
    const b = el(doc, 'button', 'dpdp-btn', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    buttons.push(b);
    return b;
  };
  const noticeLink = () => {
    if (!noticeHref) return null;
    const a = el(doc, 'a', 'dpdp-link', LABELS.notice);
    a.href = noticeHref;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  };

  // ---- banner
  const banner = el(doc, 'div', 'dpdp-banner');
  banner.setAttribute('role', 'dialog');
  banner.setAttribute('aria-modal', 'false');
  banner.setAttribute('aria-labelledby', `${uid}-bt`);
  banner.setAttribute('aria-describedby', `${uid}-bd`);
  banner.hidden = true;
  const bt = el(doc, 'h2', 'dpdp-h', title);
  bt.id = `${uid}-bt`;
  const bd = el(doc, 'p', 'dpdp-p', LABELS.intro);
  bd.id = `${uid}-bd`;
  banner.append(bt, bd);
  const bl = noticeLink();
  if (bl) {
    const p = el(doc, 'p', 'dpdp-p');
    p.append(bl);
    banner.append(p);
  }
  const bActions = el(doc, 'div', 'dpdp-actions');
  // Accept and Reject share one class: identical size, colour and weight.
  bActions.append(
    button(LABELS.accept, () => handlers.acceptAll()),
    button(LABELS.reject, () => handlers.rejectAll()),
    button(LABELS.customise, () => openPanel()),
  );
  banner.append(bActions);

  // ---- panel
  const overlay = el(doc, 'div', 'dpdp-overlay');
  overlay.hidden = true;
  const panel = el(doc, 'div', 'dpdp-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', `${uid}-pt`);
  panel.tabIndex = -1;
  const pt = el(doc, 'h2', 'dpdp-h', title);
  pt.id = `${uid}-pt`;
  panel.append(pt, el(doc, 'p', 'dpdp-p', LABELS.intro));
  const pl = noticeLink();
  if (pl) {
    const p = el(doc, 'p', 'dpdp-p');
    p.append(pl);
    panel.append(p);
  }

  const boxes: { box: HTMLInputElement; purposeId: string; key: string; required: boolean }[] = [];
  const purposeById = new Map(config.purposes.map((p) => [p.purpose_id, p]));
  const addRow = (
    parent: HTMLElement,
    label: string,
    description: string | undefined,
    opts: {
      checked: boolean;
      disabled: boolean;
      tag?: string;
      purposeId?: string;
      key?: string;
      required?: boolean;
    },
  ) => {
    const row = el(doc, 'div', 'dpdp-item');
    const lab = el(doc, 'label', 'dpdp-check');
    const box = el(doc, 'input');
    box.type = 'checkbox';
    // Never pre-ticked: a box is checked only for a required purpose or a stored GRANTED decision.
    box.checked = opts.checked;
    box.disabled = opts.disabled;
    const text = el(doc, 'span', undefined, label);
    if (opts.tag) text.append(el(doc, 'span', 'dpdp-tag', ` (${opts.tag})`));
    lab.append(box, text);
    row.append(lab);
    if (description) {
      const d = el(doc, 'p', 'dpdp-desc', description);
      d.id = `${uid}-d${boxes.length}-${parent.childElementCount}`;
      box.setAttribute('aria-describedby', d.id);
      row.append(d);
    }
    parent.append(row);
    if (opts.purposeId) {
      boxes.push({ box, purposeId: opts.purposeId, key: opts.key!, required: !!opts.required });
      box.addEventListener('change', () => {
        for (const b of boxes) if (b.purposeId === opts.purposeId) b.box.checked = box.checked;
      });
    }
  };

  const decided = current();
  const purposesBox = el(doc, 'div');
  panel.append(el(doc, 'h3', 'dpdp-h2', LABELS.purposes), purposesBox);
  for (const p of config.purposes) {
    addRow(purposesBox, p.title, p.description, {
      checked: p.required || decided[p.purpose_key] === 'GRANTED',
      disabled: p.required,
      tag: p.required ? LABELS.required : undefined,
      purposeId: p.purpose_id,
      key: p.purpose_key,
      required: p.required,
    });
  }
  const categories = config.cookie_categories ?? [];
  if (categories.length > 0) {
    const catBox = el(doc, 'div');
    panel.append(el(doc, 'h3', 'dpdp-h2', LABELS.cookies), catBox);
    for (const c of categories) {
      const purpose = c.purpose_id ? purposeById.get(c.purpose_id) : undefined;
      if (c.essential) {
        addRow(catBox, c.name, c.description, {
          checked: true,
          disabled: true,
          tag: LABELS.always,
        });
      } else if (purpose) {
        addRow(catBox, c.name, c.description, {
          checked: purpose.required || decided[purpose.purpose_key] === 'GRANTED',
          disabled: purpose.required,
          tag: purpose.required ? LABELS.required : undefined,
          purposeId: purpose.purpose_id,
          key: purpose.purpose_key,
          required: purpose.required,
        });
      } else {
        addRow(catBox, c.name, c.description, {
          checked: false,
          disabled: true,
          tag: LABELS.unavailable,
        });
      }
    }
  }

  const status = el(doc, 'p', 'dpdp-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const pActions = el(doc, 'div', 'dpdp-actions');
  pActions.append(
    button(LABELS.accept, () => handlers.acceptAll()),
    button(LABELS.reject, () => handlers.rejectAll()),
    button(LABELS.save, () => {
      const choice: Record<string, 'GRANTED' | 'DECLINED'> = {};
      for (const b of boxes) choice[b.key] = b.required || b.box.checked ? 'GRANTED' : 'DECLINED';
      handlers.save(choice);
    }),
  );
  const closeBtn = button(LABELS.close, () => closePanel());
  pActions.append(closeBtn);
  panel.append(status, pActions);
  overlay.append(panel);
  root.append(banner, overlay);

  // ---- focus trap, Escape, restore focus
  let opener: HTMLElement | null = null;
  const focusables = () =>
    Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (n) => !n.hasAttribute('disabled'),
    );
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closePanel();
    } else if (e.key === 'Tab') {
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = doc.activeElement;
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (!panel.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    }
  });
  // Clicking the dimmed backdrop closes the panel.
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) closePanel();
  });

  let bannerWanted = false;
  function openPanel() {
    // Show what is recorded now, not what was recorded when the panel was built.
    const now = current();
    for (const b of boxes) b.box.checked = b.required || now[b.key] === 'GRANTED';
    opener = (doc.activeElement as HTMLElement | null) ?? null;
    root.hidden = false;
    banner.hidden = true;
    overlay.hidden = false;
    panel.focus();
  }
  function closePanel() {
    overlay.hidden = true;
    banner.hidden = !bannerWanted;
    root.hidden = !bannerWanted;
    if (opener && opener.isConnected) opener.focus();
    opener = null;
  }

  doc.body.insertBefore(root, doc.body.firstChild);

  return {
    showBanner() {
      bannerWanted = true;
      root.hidden = false;
      banner.hidden = false;
      overlay.hidden = true;
    },
    openPanel,
    hide() {
      bannerWanted = false;
      closePanel();
    },
    setBusy(busy) {
      for (const b of buttons) b.disabled = busy;
      if (busy) status.textContent = LABELS.saving;
    },
    setStatus(message) {
      status.textContent = message;
      if (message && overlay.hidden) {
        // Failed from the banner: show the message where it can be read.
        openPanel();
      }
    },
    destroy() {
      root.remove();
      removeStyles();
    },
  };
}
