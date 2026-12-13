import { Router } from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { httpError } from '../errors.js';
import { assertUuid } from '../ids.js';

export function whatsappRouter({ auth, subscriptions, sessionRecords, registry, events }) {
  const router = Router();
  router.use(auth);

  const writeLimit = rateLimit({ windowMs: 60_000, max: 8 });
  const readLimit = rateLimit({ windowMs: 60_000, max: 60 });

  router.get('/sessions', readLimit, asyncHandler(async (req, res) => {
    const rows = await sessionRecords.list(req.user.id);
    const sessions = await Promise.all(rows.map(async (row) => {
      const live = registry.get(req.user.id, row.id);
      return sessionRecords.publicView(row, live ? live.snapshot() : {});
    }));
    res.json({ success: true, sessions });
  }));

  router.post('/connect', writeLimit, asyncHandler(async (req, res) => {
    let sessionId = req.body?.sessionId;
    if (sessionId) {
      await sessionRecords.getOwned(req.user.id, sessionId);
    } else {
      await subscriptions.assertCanCreateSession(req.user.id);
      const created = await sessionRecords.create(req.user.id);
      sessionId = created.id;
    }
    await subscriptions.assertCanUsePremium(req.user.id);
    const snapshot = await registry.connect(req.user.id, sessionId);
    res.status(202).json({ success: true, session: snapshot });
  }));

  router.post('/pair', writeLimit, asyncHandler(async (req, res) => {
    const sessionId = assertUuid(req.body?.sessionId, 'sessionId');
    await subscriptions.assertCanUsePremium(req.user.id);
    const result = await registry.pair(req.user.id, sessionId, req.body?.phoneNumber);
    res.json({ success: true, sessionId, pairingCode: result.pairingCode });
  }));

  router.get('/status', readLimit, asyncHandler(async (req, res) => {
    const sessionId = assertUuid(req.query.sessionId, 'sessionId');
    const status = await registry.status(req.user.id, sessionId);
    res.json({ success: true, session: status });
  }));

  router.get('/qr', readLimit, asyncHandler(async (req, res) => {
    const sessionId = assertUuid(req.query.sessionId, 'sessionId');
    const qr = await registry.qr(req.user.id, sessionId);
    res.json({ success: true, sessionId, ...qr });
  }));

  router.post('/reconnect', writeLimit, asyncHandler(async (req, res) => {
    const sessionId = assertUuid(req.body?.sessionId, 'sessionId');
    await subscriptions.assertCanUsePremium(req.user.id);
    const snapshot = await registry.reconnect(req.user.id, sessionId);
    res.json({ success: true, session: snapshot });
  }));

  router.post('/disconnect', writeLimit, asyncHandler(async (req, res) => {
    const sessionId = assertUuid(req.body?.sessionId, 'sessionId');
    const snapshot = await registry.disconnect(req.user.id, sessionId);
    res.json({ success: true, session: snapshot });
  }));

  router.delete('/session', writeLimit, asyncHandler(async (req, res) => {
    const sessionId = assertUuid(req.body?.sessionId || req.query.sessionId, 'sessionId');
    await registry.destroy(req.user.id, sessionId);
    res.json({ success: true, deleted: sessionId });
  }));

  router.get('/events', readLimit, asyncHandler(async (req, res) => {
    const sessionId = assertUuid(req.query.sessionId, 'sessionId');
    await sessionRecords.getOwned(req.user.id, sessionId);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    const write = (payload) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    write({ type: 'hello', sessionId });
    const unsub = events.subscribe(req.user.id, sessionId, write);
    req.on('close', unsub);
  }));

  router.get('/:sessionId/forbidden-probe', asyncHandler(async () => {
    throw httpError(404, 'Not found', 'NOT_FOUND');
  }));

  return router;
}
