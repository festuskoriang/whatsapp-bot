import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { authRouter, meRouter } from './routes/auth.js';
import { whatsappRouter } from './routes/whatsapp.js';
import { authMiddleware } from './middleware/auth.js';
import { errorHandler, securityHeaders, asyncHandler } from './middleware/errorHandler.js';
import { PINNED_BAILEYS } from './whatsapp/baileysFactory.js';

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(cors({
    origin: ctx.config.corsOrigin === true ? true : ctx.config.corsOrigin,
    credentials: true
  }));
  app.use(express.json({ limit: '32kb' }));

  const auth = authMiddleware(ctx.users);

  app.get('/api/health', asyncHandler(async (_req, res) => {
    const db = await ctx.store.health();
    res.json({
      success: true,
      name: 'StatusHub API',
      version: '1.0.0',
      db,
      whatsapp: ctx.registry.stats(),
      baileys: {
        package: PINNED_BAILEYS.package,
        version: PINNED_BAILEYS.version,
        commit: PINNED_BAILEYS.commit
      }
    });
  }));

  app.post('/api/billing/stripe-webhook', asyncHandler(async (req, res) => {
    if (ctx.config.stripeWebhookSecret) {
      const provided = req.headers['stripe-signature'];
      if (provided !== ctx.config.stripeWebhookSecret) {
        return res.status(401).json({ success: false, error: { code: 'INVALID_SIGNATURE' } });
      }
    }
    const result = await ctx.subscriptions.applyStripeEvent(req.body || {});
    res.json({ success: true, result });
  }));

  app.use('/api/auth', authRouter(ctx));
  app.use('/api', meRouter({ ...ctx, auth }));
  app.use('/api/whatsapp', whatsappRouter({ ...ctx, auth, events: ctx.registry.events }));

  if (fs.existsSync(ctx.config.clientDir)) {
    app.use(express.static(ctx.config.clientDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      res.sendFile(path.join(ctx.config.clientDir, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
