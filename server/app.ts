import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { getDb } from './db/database.js';
import { adminRoutes } from './routes/adminRoutes.js';
import { authRoutes } from './routes/authRoutes.js';
import { checkoutRoutes } from './routes/checkoutRoutes.js';
import { deviceRoutes, smsRoutes } from './routes/deviceRoutes.js';
import { externalRoutes } from './routes/externalRoutes.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false, // Allows preview inside AI Studio iframe while keeping other security headers
      crossOriginEmbedderPolicy: false,
    })
  );

  const allowedSet = new Set<string>(['https://payment.dhroon.xyz', ...env.allowedOrigins]);
  if (env.appUrl) {
    try {
      allowedSet.add(new URL(env.appUrl).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (allowedSet.has(origin)) {
          callback(null, true);
          return;
        }
        if (!env.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error('Origin not allowed by CORS policy'));
      },
      credentials: false,
    })
  );

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf.toString('utf8');
      },
    })
  );

  // Health Checks
  const healthHandler = (_req: express.Request, res: express.Response) => {
    try {
      const db = getDb();
      db.prepare('SELECT 1').get();
      res.json({
        status: 'ok',
        service: 'dhroon-payledger-backend',
        version: 'v1',
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({ status: 'degraded', error: 'DATABASE_UNAVAILABLE' });
    }
  };

  app.get('/api/health', healthHandler);
  app.get('/api/v1/health', healthHandler);

  // Versioned API v1 Routes
  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/checkout', checkoutRoutes);
  app.use('/api/v1/devices', deviceRoutes);
  app.use('/api/v1/sms', smsRoutes);
  app.use('/api/v1/integrations/ext', externalRoutes);
  app.use('/api/v1/admin', adminRoutes);

  // API 404 handler
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'ENDPOINT_NOT_FOUND', message: 'API route does not exist' });
  });

  // Global error handler (never leaks stack traces)
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err.message === 'Origin not allowed by CORS policy') {
        res.status(403).json({ error: 'CORS_FORBIDDEN', message: err.message });
        return;
      }
      res.status(500).json({ error: 'INTERNAL_SERVER_ERROR', message: 'Unexpected server error' });
    }
  );

  return app;
}
