const CACHE_NAME = 'noor-mushaf-v20';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './quran-full.json'
];
const AUDIO_ASSETS = [
  './audio/adhan/adhan_makkah.mp3',
  './audio/dhikr/salawat.mp3',
  './audio/dhikr/dhikr_subhan.mp3',
  './audio/dhikr/dhikr_istighfar.mp3',
  './audio/dhikr/dhikr_tahlil.mp3',
  './audio/dhikr/dhikr_hawqala.mp3',
  './audio/dhikr/dhikr_ainni.mp3',
  './audio/dhikr/dhikr_hayyu.mp3',
  './audio/ruqyah/dua1.mp3',
  './audio/ruqyah/dua2.mp3',
  './audio/ruqyah/dua3.mp3',
  './audio/ruqyah/dua4.mp3',
  './audio/ruqyah/dua5.mp3',
  './audio/ruqyah/dua6.mp3',
  './audio/ruqyah/dua7.mp3',
  './audio/ruqyah/dua7_repeat.mp3'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(CORE_ASSETS);
      // Cache offline Ruqyah, Adhan & Dhikr MP3s individually so one transient failure won't block install
      await Promise.all(
        AUDIO_ASSETS.map((url) => cache.add(url).catch(() => {}))
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function respondWithCachedAudioRange(request, cacheKeyUrl) {
  const cached = await caches.match(cacheKeyUrl);
  if (!cached) {
    return new Response('Offline audio not cached', { status: 503 });
  }
  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) return cached;

  const buf = await cached.arrayBuffer();
  const total = buf.byteLength;
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match) return cached;

  const start = match[1] ? parseInt(match[1], 10) : 0;
  const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
  if (isNaN(start) || isNaN(end) || start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` }
    });
  }
  const slice = buf.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(slice.byteLength)
    }
  });
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;
  if (reqUrl.pathname.startsWith('/api/')) return;
  if (reqUrl.pathname.endsWith('.apk')) return;

  // Never cache version.json so online update checks are always fresh
  if (reqUrl.pathname === '/version.json') {
    event.respondWith(fetch(event.request, { cache: 'no-store' }));
    return;
  }

  // Local Ruqyah, Adhan & Dhikr MP3s: try network when online, fall back cleanly to offline cache with Range support
  if ((reqUrl.pathname.startsWith('/audio/ruqyah/') || reqUrl.pathname.startsWith('/audio/adhan/') || reqUrl.pathname.startsWith('/audio/dhikr/')) && reqUrl.pathname.endsWith('.mp3')) {
    event.respondWith(
      fetch(event.request).catch(() => respondWithCachedAudioRange(event.request, reqUrl.pathname))
    );
    return;
  }

  if (event.request.headers.has('range')) return;

  // Heavy immutable-ish data (quran-full.json): Cache-First for instant offline speed, update in background when online
  if (reqUrl.pathname === '/quran-full.json') {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        const netFetch = fetch(event.request).then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
          }
          return res;
        }).catch(() => cached);
        return cached || netFetch;
      })
    );
    return;
  }

  // App shell (index.html, manifest, icons): Network-First when online for immediate auto-updates, seamless Cache fallback when offline
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match('./index.html')))
  );
});
