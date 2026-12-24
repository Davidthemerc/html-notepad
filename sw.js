const CACHE_NAME = 'html-notepad-v3.7.0';
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./assets/styles.css",
  "./assets/js/00-core.js",
  "./assets/js/01-spell-dictionary.js",
  "./assets/js/02-spellcheck.js",
  "./assets/js/03-app-settings.js",
  "./assets/js/04-storage.js",
  "./assets/js/05-layout-rulers.js",
  "./assets/js/06-filesystem.js",
  "./assets/js/07-tabs-session-split.js",
  "./assets/js/08-markdown.js",
  "./assets/js/09-import-export.js",
  "./assets/js/09a-docx-import.js",
  "./assets/js/09b-docx-export.js",
  "./assets/js/10-protection.js",
  "./assets/js/11-trash.js",
  "./assets/js/12-backup-restore.js",
  "./assets/js/13-editor-selection-links.js",
  "./assets/js/14-font-color.js",
  "./assets/js/14a-bulk-edits.js",
  "./assets/js/15-document-tools.js",
  "./assets/js/15a-checklists.js",
  "./assets/js/16-context-clipboard-print.js",
  "./assets/js/17-dirty-recovery-settings.js",
  "./assets/js/18-find-replace.js",
  "./assets/js/18a-outline.js",
  "./assets/js/19-tab-key.js",
  "./assets/js/20-editor-events.js",
  "./assets/js/21-help-manual.js",
  "./assets/js/22-event-binding.js",
  "./assets/js/23-startup.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener('install', event => {
  // cache: 'reload' bypasses the browser HTTP cache. Without it, a host that sends
  // Cache-Control: max-age (GitHub Pages: 10 minutes) lets a new worker pre-cache the OLD
  // files under the new cache name, so the update installs but the app does not change.
  event.waitUntil(caches.open(CACHE_NAME).then(cache =>
    Promise.all(APP_SHELL.map(url => cache.add(new Request(url, { cache: 'reload' })))))
  );
  // Deliberately do not call skipWaiting() here. An installed update waits
  // until the user chooses Restart Now or all old-version clients close.
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        // Never let an optional runtime-cache write break a successful fetch.
        if (response && response.ok) {
          const copy = response.clone();
          event.waitUntil(
            caches.open(CACHE_NAME)
              .then(cache => cache.put(request, copy))
              .catch(() => {})
          );
        }
        return response;
      });
    })
  );
});
