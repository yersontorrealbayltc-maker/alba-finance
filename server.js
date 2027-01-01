import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAlbaCreditRouter, startBcvAutoScheduler } from './server/albaCreditApi.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const distDir = path.join(__dirname, 'dist');

app.disable('x-powered-by');

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'alba-finance',
    albaCreditEnabled: process.env.ALBA_CREDIT_ENABLED !== 'false',
  });
});

if (process.env.ALBA_CREDIT_ENABLED !== 'false') {
  app.use('/api/alba-credit', createAlbaCreditRouter());
  startBcvAutoScheduler();
}

const FIREBASE_AUTH_ORIGIN = 'https://fifth-ability-d7cdj.firebaseapp.com';
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'accept-encoding',
]);

async function proxyToFirebaseHosting(req, res) {
  try {
    const targetUrl = `${FIREBASE_AUTH_ORIGIN}${req.originalUrl}`;
    const forwardHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
      forwardHeaders[key] = Array.isArray(value) ? value.join(', ') : value;
    }
    forwardHeaders['x-forwarded-host'] = req.headers.host || '';
    forwardHeaders['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || req.protocol || 'https';

    let body;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      if (chunks.length > 0) {
        body = Buffer.concat(chunks);
      }
    }

    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: forwardHeaders,
      body,
      redirect: 'manual',
    });

    res.status(upstream.status);

    const setCookies =
      typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
    upstream.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (
        lower === 'set-cookie' ||
        lower === 'content-encoding' ||
        lower === 'transfer-encoding' ||
        lower === 'connection' ||
        lower === 'content-length'
      ) {
        return;
      }
      res.setHeader(key, val);
    });
    if (setCookies.length > 0) {
      res.setHeader('set-cookie', setCookies);
    }

    const arrayBuf = await upstream.arrayBuffer();
    res.send(Buffer.from(arrayBuf));
  } catch (err) {
    console.error('Firebase auth reverse proxy error:', err);
    res.status(502).send('Error al conectar con Firebase Authentication.');
  }
}

app.use('/__/auth', proxyToFirebaseHosting);
app.use('/__/firebase', proxyToFirebaseHosting);

app.use(express.static(distDir, { maxAge: '1h', index: false }));

app.get('*', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`Alba Finance server listening on http://localhost:${port}`);
});
