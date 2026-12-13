import { httpError } from '../errors.js';

export function rateLimit({ windowMs = 60_000, max = 30, keyFn } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    if (process.env.NODE_ENV === 'test') return next();
    const key = (keyFn ? keyFn(req) : req.user?.id || req.ip) || 'anon';
    const now = Date.now();
    const bucket = hits.get(key) || [];
    const fresh = bucket.filter((t) => now - t < windowMs);
    if (fresh.length >= max) {
      return next(httpError(429, 'Too many requests. Please wait and try again.', 'RATE_LIMIT'));
    }
    fresh.push(now);
    hits.set(key, fresh);
    next();
  };
}
