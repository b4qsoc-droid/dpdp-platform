/* global document, window, Event */
// Synthetic "marketing pixel". It only sets a cookie and a flag.
document.cookie = '_test_marketing=1; Path=/; SameSite=Lax';
window.__pixelLoaded = true;
window.dispatchEvent(new Event('test-site:update'));
