const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT) || 8080;
const ROOT = __dirname;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.apk': 'application/vnd.android.package-archive',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

function proxyAudio(req, res, targetUrlStr, redirectsLeft = 5) {
  let targetUrl;
  try {
    targetUrl = new URL(targetUrlStr);
    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid URL protocol');
      return;
    }
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Invalid URL');
    return;
  }

  const client = targetUrl.protocol === 'https:' ? https : http;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': '*/*'
  };
  if (targetUrl.hostname.includes('translate.google.com')) {
    headers['Referer'] = 'https://translate.google.com/';
  }
  if (req.headers.range) {
    headers['Range'] = req.headers.range;
  }

  const proxyReq = client.get(targetUrl, { headers }, (proxyRes) => {
    const status = proxyRes.statusCode || 502;
    if ([301, 302, 303, 307, 308].includes(status) && proxyRes.headers.location && redirectsLeft > 0) {
      proxyRes.resume();
      const nextUrl = new URL(proxyRes.headers.location, targetUrl).toString();
      proxyAudio(req, res, nextUrl, redirectsLeft - 1);
      return;
    }

    const outHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': proxyRes.headers['content-type'] || 'audio/mpeg',
      'Accept-Ranges': proxyRes.headers['accept-ranges'] || 'bytes',
      'Cache-Control': 'public, max-age=86400'
    };
    if (proxyRes.headers['content-length']) outHeaders['Content-Length'] = proxyRes.headers['content-length'];
    if (proxyRes.headers['content-range']) outHeaders['Content-Range'] = proxyRes.headers['content-range'];

    res.writeHead(status, outHeaders);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Audio proxy error');
    }
  });
  proxyReq.setTimeout(25000, () => {
    proxyReq.destroy();
  });
}

function serveFile(req, res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const baseName = path.basename(filePath).toLowerCase();
    const contentType = baseName === 'manifest.json'
      ? 'application/manifest+json; charset=utf-8'
      : (MIME_TYPES[ext] || 'application/octet-stream');

    let cacheControl = 'public, max-age=3600';
    if (baseName === 'version.json' || baseName === 'sw.js' || baseName === 'index.html') {
      cacheControl = 'no-cache, no-store, must-revalidate';
    } else if (ext === '.mp3' || ext === '.png' || baseName === 'quran-full.json') {
      cacheControl = 'public, max-age=604800';
    }

    const total = stat.size;
    const range = req.headers.range;

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
        if (isNaN(start) || isNaN(end) || start > end || start >= total) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Cache-Control': cacheControl
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  if (pathname === '/api/audio') {
    const target = reqUrl.searchParams.get('url');
    if (!target) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Missing url parameter');
      return;
    }
    proxyAudio(req, res, target);
    return;
  }

  if (pathname === '/api/tts') {
    const q = (reqUrl.searchParams.get('q') || '').trim().slice(0, 200);
    const tl = (reqUrl.searchParams.get('tl') || 'ar').replace(/[^a-zA-Z-]/g, '') || 'ar';
    if (!q) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Missing q parameter');
      return;
    }
    const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(q)}`;
    proxyAudio(req, res, ttsUrl);
    return;
  }

  let relPath = pathname === '/' ? '/index.html'
    : pathname === '/download' || pathname === '/download/' ? '/download.html'
    : pathname;

  const safePath = path.normalize(path.join(ROOT, relPath));
  if (!safePath.startsWith(ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  serveFile(req, res, safePath);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Noor Al-Mushaf server listening on port ${PORT}`);
});
