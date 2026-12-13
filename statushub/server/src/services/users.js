import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { newId } from '../ids.js';
import { httpError } from '../errors.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createUserService({ store, config }) {
  function signToken(user) {
    return jwt.sign({ sub: user.id, email: user.email }, config.jwtSecret, {
      expiresIn: config.jwtExpiresIn
    });
  }

  return {
    async register({ email, password }) {
      const normalized = String(email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(normalized)) throw httpError(400, 'Enter a valid email address', 'INVALID_EMAIL');
      if (!password || String(password).length < 8) {
        throw httpError(400, 'Password must be at least 8 characters', 'WEAK_PASSWORD');
      }
      const existing = await store.queryOne('SELECT id FROM users WHERE email = ?', [normalized]);
      if (existing) throw httpError(409, 'An account with that email already exists', 'EMAIL_TAKEN');
      const id = newId();
      const now = new Date().toISOString();
      const passwordHash = await bcrypt.hash(String(password), 12);
      await store.run(
        'INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [id, normalized, passwordHash, now, now]
      );
      const user = { id, email: normalized };
      return { user, token: signToken(user) };
    },

    async login({ email, password }) {
      const normalized = String(email || '').trim().toLowerCase();
      const row = await store.queryOne('SELECT id, email, password_hash FROM users WHERE email = ?', [normalized]);
      if (!row) throw httpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
      const ok = await bcrypt.compare(String(password || ''), row.password_hash);
      if (!ok) throw httpError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
      const user = { id: row.id, email: row.email };
      return { user, token: signToken(user) };
    },

    async getById(id) {
      return store.queryOne('SELECT id, email, created_at FROM users WHERE id = ?', [id]);
    },

    verifyToken(token) {
      try {
        return jwt.verify(token, config.jwtSecret);
      } catch {
        throw httpError(401, 'Authentication required', 'INVALID_TOKEN');
      }
    }
  };
}
