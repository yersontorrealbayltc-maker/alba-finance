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

app.use(express.static(distDir, { maxAge: '1h', index: false }));

app.get('*', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`Alba Finance server listening on http://localhost:${port}`);
});
