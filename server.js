import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAlbaCreditRouter, startBcvAutoScheduler } from './server/albaCreditApi.js';
import { securityHeadersMiddleware } from './server/middleware/securityHeaders.js';
import { proxyToFirebaseHosting } from './server/middleware/firebaseAuthProxy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp() {
  const app = express();
  const distDir = path.join(__dirname, 'dist');

  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'alba-finance',
      albaCreditEnabled: process.env.ALBA_CREDIT_ENABLED !== 'false',
      appCheckMode: process.env.APP_CHECK_ENFORCE === 'true' ? 'enforce' : 'monitor',
    });
  });

  if (process.env.ALBA_CREDIT_ENABLED !== 'false') {
    app.use('/api/alba-credit', createAlbaCreditRouter());
  }

  app.use('/__/auth', proxyToFirebaseHosting);
  app.use('/__/firebase', proxyToFirebaseHosting);

  app.use(express.static(distDir, { maxAge: '1h', index: false }));

  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });

  return app;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const app = createApp();
  if (process.env.ALBA_CREDIT_ENABLED !== 'false') {
    startBcvAutoScheduler();
  }
  const port = Number(process.env.PORT || 8080);
  const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

  app.listen(port, host, () => {
    console.log(`Alba Finance server listening on http://localhost:${port}`);
  });
}
