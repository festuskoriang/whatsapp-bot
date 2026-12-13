import { httpError } from '../errors.js';

export function authMiddleware(users) {
  return async (req, res, next) => {
    try {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : req.query?.access_token;
      if (!token) throw httpError(401, 'Authentication required', 'UNAUTHENTICATED');
      const payload = users.verifyToken(token);
      const user = await users.getById(payload.sub);
      if (!user) throw httpError(401, 'Authentication required', 'UNAUTHENTICATED');
      req.user = { id: user.id, email: user.email };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function wsAuthenticate(users, rawToken) {
  if (!rawToken) throw httpError(401, 'Authentication required', 'UNAUTHENTICATED');
  const payload = users.verifyToken(rawToken);
  return payload.sub;
}
