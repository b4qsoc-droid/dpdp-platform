/* global document, window, Event */
// Synthetic "analytics" script. It only sets a cookie and a flag.
document.cookie = '_test_analytics=1; Path=/; SameSite=Lax';
window.__analyticsLoaded = true;
window.dispatchEvent(new Event('test-site:update'));
