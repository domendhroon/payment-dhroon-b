import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './server/app.js';
import { env } from './server/config/env.js';
import { getDb } from './server/db/database.js';
import { evaluateOfflineDevices } from './server/services/deviceReliabilityService.js';
import { processPendingWebhooks } from './server/services/webhookService.js';

async function startServer() {
  const db = getDb();
  const app = createApp();

  if (!env.isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  // Periodic webhook delivery & device offline alert sweep (every 15 seconds)
  const workerTimer = setInterval(() => {
    try {
      evaluateOfflineDevices(db);
    } catch {
      // Alert errors should not crash worker loop
    }
    processPendingWebhooks(db, 10).catch(() => {
      // Errors recorded inside webhook_deliveries
    });
  }, 15_000);
  workerTimer.unref();

  const port = env.port || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Dhroon PayLedger server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Dhroon PayLedger server:', err);
  process.exit(1);
});
