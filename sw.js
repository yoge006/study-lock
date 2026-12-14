/* Study Lock service worker.
   Makes the app installable and lets its pages open without a connection.
   - Own files: network first, so a new version shows as soon as it is published; the saved copy is the fallback.
   - Pinned library and fonts: saved copy first.
   - Supabase and Google requests are never touched or stored. */
var SHELL = 'studylock-shell-v1';
var LIBS = 'studylock-libs-v1';
var SHELL_FILES = ['./', 'app.js', 'config.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
var LIB_FILES = ['https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js'];
var LIB_HOSTS = { 'cdn.jsdelivr.net': 1, 'fonts.googleapis.com': 1, 'fonts.gstatic.com': 1 };

self.addEventListener('install', function (event) {
  event.waitUntil(Promise.all([
    caches.open(SHELL).then(function (c) { return c.addAll(SHELL_FILES); }),
    caches.open(LIBS).then(function (c) { return c.addAll(LIB_FILES); }).catch(function () {})
  ]).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('studylock-') === 0 && k !== SHELL && k !== LIBS; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function ownFile(req, url) {
  var page = req.mode === 'navigate';
  return caches.open(SHELL).then(function (cache) {
    // Files other than the page skip the browser's 10-minute copy (GitHub Pages sends max-age=600), so a new app.js
    // is picked up on the next load. 'no-cache' still lets an unchanged file come back as a short 304.
    return fetch(req, page ? undefined : { cache: 'no-cache' }).then(function (res) {
      // A page load is always stored under the plain start address, so sign-in codes in the URL are never kept.
      if (res && res.ok) { if (page) cache.put('./', res.clone()); else if (!url.search) cache.put(req, res.clone()); }
      return res;
    }).catch(function () {
      return (page ? cache.match('./') : cache.match(req, { ignoreSearch: true })).then(function (hit) { return hit || Response.error(); });
    });
  });
}

function libFile(req) {
  return caches.open(LIBS).then(function (cache) {
    return cache.match(req).then(function (hit) {
      return hit || fetch(req).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
        return res;
      });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin === self.location.origin) event.respondWith(ownFile(req, url));
  else if (LIB_HOSTS[url.hostname]) event.respondWith(libFile(req));
});
