const V = 'hk-v4';
const SHELL = [
    './',
    'index.html',
    'styles.css',
    'manifest.webmanifest',
    'icon.svg',
    'js/app.js',
    'js/split.js',
    'js/store.js',
    'js/sync.js',
    'js/util.js',
    'js/i18n.js',
    'js/ocr.js',
    'js/qr.js',
    'js/config.js',
];

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)));
});

self.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())
    );
});

// Stale-while-revalidate for GETs (app shell + OCR engine/language data after first use).
self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.method !== 'GET' || req.url.includes('.supabase.co')) return;
    e.respondWith(
        caches.open(V).then(async (c) => {
            const hit = await c.match(req, { ignoreSearch: true });
            const net = fetch(req)
                .then((r) => {
                    if (r && (r.ok || r.type === 'opaque')) c.put(req, r.clone());
                    return r;
                })
                .catch(() => hit);
            return hit || net;
        })
    );
});
