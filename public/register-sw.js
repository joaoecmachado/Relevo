/*
 * Regista o service worker (sw.js), que faz duas coisas:
 *  - junta às respostas os cabeçalhos de isolamento entre origens, de que a
 *    memória partilhada do emulador precisa e que o GitHub Pages não envia;
 *  - guarda a app no dispositivo, para abrir sem rede.
 * Na primeira visita a página recarrega uma vez, já servida por ele.
 */
(() => {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  // em desenvolvimento os cabeçalhos vêm do servidor e guardar cópias só atrapalha
  if (window.crossOriginIsolated && local) return;
  const KEY = 'relevo-sw-reload';
  const reloadOnce = () => {
    if (window.crossOriginIsolated || sessionStorage.getItem(KEY)) return;
    sessionStorage.setItem(KEY, '1');
    location.reload();
  };
  if (window.crossOriginIsolated) sessionStorage.removeItem(KEY);
  navigator.serviceWorker.addEventListener('controllerchange', reloadOnce);
  navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then((registration) => {
    if (registration.active && !navigator.serviceWorker.controller) reloadOnce();
    if (navigator.serviceWorker.controller && !window.crossOriginIsolated) reloadOnce();
  }, (error) => console.warn('service worker', error));
})();
