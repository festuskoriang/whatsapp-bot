import { newId, assertUuid } from '../ids.js';
import { httpError } from '../errors.js';
import { deriveMasterKey, generateSessionKey, wrapSessionKey, unwrapSessionKey } from '../whatsapp/crypto.js';
import { ConnectionState } from '../whatsapp/states.js';

export function createSessionRecordService({ store, config }) {
  const masterKey = deriveMasterKey(config.sessionMasterKey);

  return {
    async create(userId) {
      const id = newId();
      const now = new Date().toISOString();
      const sessionKey = generateSessionKey();
      const wrapped = wrapSessionKey(sessionKey, masterKey);
      await store.transaction(async (tx) => {
        const db = tx || store;
        await db.run(
          `INSERT INTO whatsapp_sessions (id, user_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
          [id, userId, ConnectionState.DISCONNECTED, now, now]
        );
        await db.run(
          `INSERT INTO session_secrets (session_id, user_id, wrapped_key, created_at)
           VALUES (?, ?, ?, ?)`,
          [id, userId, JSON.stringify(wrapped), now]
        );
      });
      return { id, userId, status: ConnectionState.DISCONNECTED };
    },

    async getOwned(userId, sessionId) {
      assertUuid(sessionId, 'sessionId');
      const row = await store.queryOne(
        'SELECT * FROM whatsapp_sessions WHERE id = ? AND user_id = ?',
        [sessionId, userId]
      );
      if (!row) throw httpError(404, 'WhatsApp session not found', 'SESSION_NOT_FOUND');
      return row;
    },

    async list(userId) {
      return store.query(
        `SELECT id, user_id, status, phone_number, last_connected_at, last_error, health, created_at, updated_at
         FROM whatsapp_sessions WHERE user_id = ? ORDER BY created_at DESC`,
        [userId]
      );
    },

    async listRecoverable() {
      return store.query(
        `SELECT id, user_id, status FROM whatsapp_sessions
         WHERE status IN ('CONNECTED', 'RECONNECTING', 'CONNECTING', 'WAITING_FOR_PAIRING')`
      );
    },

    async update(sessionId, userId, fields) {
      await this.getOwned(userId, sessionId);
      const now = new Date().toISOString();
      const sets = ['updated_at = ?'];
      const params = [now];
      for (const [key, value] of Object.entries(fields)) {
        if (!['status', 'phone_number', 'last_connected_at', 'last_error', 'health'].includes(key)) continue;
        sets.push(`${key} = ?`);
        params.push(value);
      }
      params.push(sessionId, userId);
      await store.run(
        `UPDATE whatsapp_sessions SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`,
        params
      );
    },

    async loadEncryptionKey(userId, sessionId) {
      const secret = await store.queryOne(
        'SELECT wrapped_key, user_id FROM session_secrets WHERE session_id = ? AND user_id = ?',
        [sessionId, userId]
      );
      if (!secret) throw httpError(404, 'Session encryption key not found', 'SESSION_KEY_MISSING');
      return unwrapSessionKey(JSON.parse(secret.wrapped_key), masterKey);
    },

    async deleteOwned(userId, sessionId) {
      await this.getOwned(userId, sessionId);
      await store.transaction(async (tx) => {
        const db = tx || store;
        await db.run('DELETE FROM session_secrets WHERE session_id = ? AND user_id = ?', [sessionId, userId]);
        await db.run('DELETE FROM whatsapp_sessions WHERE id = ? AND user_id = ?', [sessionId, userId]);
      });
    },

    publicView(row, live = {}) {
      return {
        id: row.id,
        status: live.state || row.status,
        phoneNumber: live.phoneNumber || row.phone_number || null,
        lastConnectedAt: live.lastConnectedAt || row.last_connected_at,
        lastError: live.lastError || row.last_error,
        health: live.health || (row.health ? safeParse(row.health) : null),
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }
  };
}

function safeParse(value) {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
}
