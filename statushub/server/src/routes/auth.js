import { Router } from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { rateLimit } from '../middleware/rateLimit.js';

export function authRouter({ users, subscriptions }) {
  const router = Router();
  const limit = rateLimit({ windowMs: 60_000, max: 10, keyFn: (req) => req.ip });

  router.post('/register', limit, asyncHandler(async (req, res) => {
    const { user, token } = await users.register(req.body || {});
    const sub = await subscriptions.ensureForUser(user.id);
    res.status(201).json({
      success: true,
      token,
      user,
      subscription: subscriptions.publicView(sub)
    });
  }));

  router.post('/login', limit, asyncHandler(async (req, res) => {
    const { user, token } = await users.login(req.body || {});
    const sub = await subscriptions.ensureForUser(user.id);
    res.json({
      success: true,
      token,
      user,
      subscription: subscriptions.publicView(sub)
    });
  }));

  return router;
}

export function meRouter({ users, subscriptions, auth }) {
  const router = Router();
  router.get('/me', auth, asyncHandler(async (req, res) => {
    const user = await users.getById(req.user.id);
    const sub = await subscriptions.getForUser(req.user.id);
    res.json({
      success: true,
      user,
      subscription: subscriptions.publicView(sub)
    });
  }));
  return router;
}
