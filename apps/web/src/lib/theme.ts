/**
 * Light/dark theme. The choice ('light', 'dark', or none = follow the system) is kept in localStorage
 * on this device only; nothing is sent to the server. THEME_SCRIPT runs in <head> before the first
 * paint (with the request's CSP nonce) and sets <html data-theme>, which the design tokens read. It
 * also follows later system changes and choices made in another tab or by the toggle.
 */
export const THEME_STORAGE_KEY = 'dpdp-theme';
export const THEME_CHANGE_EVENT = 'dpdp-theme-change';

export type ThemeChoice = 'system' | 'light' | 'dark';

export const THEME_SCRIPT = `(function(){var k=${JSON.stringify(THEME_STORAGE_KEY)},d=document.documentElement,m=window.matchMedia('(prefers-color-scheme: dark)');function a(){var p=null;try{p=localStorage.getItem(k)}catch(e){}d.setAttribute('data-theme',p==='dark'||(p!=='light'&&m.matches)?'dark':'light')}a();m.addEventListener('change',a);window.addEventListener('storage',function(e){if(e.key===k)a()});window.addEventListener(${JSON.stringify(THEME_CHANGE_EVENT)},a)})();`;

export function readThemeChoice(): ThemeChoice {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

/** Sets <html data-theme> from the stored choice and the system setting, as THEME_SCRIPT does. */
export function applyThemeChoice(): void {
  const choice = readThemeChoice();
  const dark =
    choice === 'dark' ||
    (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
}

export function storeThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Storage blocked: the choice lasts for this page only.
    document.documentElement.setAttribute(
      'data-theme',
      choice === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : choice,
    );
    return;
  }
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}
