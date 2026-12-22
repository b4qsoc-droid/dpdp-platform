/* global document, window, setTimeout, setInterval */
// Shows the state on the page. Plain DOM, no inline script (strict CSP).
function render() {
  document.getElementById('analytics-state').textContent = window.__analyticsLoaded ? 'yes' : 'no';
  document.getElementById('pixel-state').textContent = window.__pixelLoaded ? 'yes' : 'no';
  document.getElementById('cookie-state').textContent =
    document.cookie
      .split(';')
      .map((c) => c.trim().split('=')[0])
      .filter(Boolean)
      .join(', ') || '(none)';
  const consent = window.dpdp ? window.dpdp.getConsent() : {};
  document.getElementById('consent-state').textContent =
    Object.keys(consent).length === 0
      ? '(undecided)'
      : Object.entries(consent)
          .map(([k, v]) => k + '=' + v)
          .join(', ');
}
window.addEventListener('test-site:update', render);
document.addEventListener('dpdp:consent-change', render);
window.addEventListener('load', () => setTimeout(render, 300));
setInterval(render, 1000);

// Page code that loads a script the way tag managers do: the SDK must hold it back until granted.
document.getElementById('inject-analytics').addEventListener('click', () => {
  const s = document.createElement('script');
  s.src = '/fake-analytics.js';
  document.head.appendChild(s);
});
