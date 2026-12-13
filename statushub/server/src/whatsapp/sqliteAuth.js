import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encryptJson, decryptJson, bufferReplacer, bufferReviver } from './crypto.js';
import { logger } from '../logger.js';

const AUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS auth_kv (
  category TEXT NOT NULL,
  id TEXT NOT NULL,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  tag TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (category, id)
);
`;

function openSqlite(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(AUTH_SCHEMA);
  const check = db.prepare('PRAGMA integrity_check').get();
  const result = check?.integrity_check || check?.['integrity_check'];
  if (result && result !== 'ok') {
    const err = new Error('WhatsApp session database failed integrity check');
    err.code = 'DB_CORRUPT';
    throw err;
  }
  return db;
}

function nowIso() {
  return new Date().toISOString();
}

async function defaultInitCreds() {
  try {
    const baileys = await import('baileys');
    const init = baileys.initAuthCreds || baileys.default?.initAuthCreds;
    if (typeof init === 'function') return init();
  } catch {
    // Tests and environments without Baileys still need a placeholder creds object.
  }
  return { noiseKey: null, signedIdentityKey: null, signedPreKey: null, registrationId: 0, advSecretKey: null, processedHistoryMessages: [], nextPreKeyId: 1, firstUnuploadedPreKeyId: 1, accountSettings: { unarchiveChats: false } };
}

export function createSqliteAuthState({ dbPath, encryptionKey, initCreds }) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== 32) {
    throw new Error('Session encryption key must be 32 bytes');
  }

  const db = openSqlite(dbPath);
  const selectStmt = db.prepare('SELECT iv, ciphertext, tag FROM auth_kv WHERE category = ? AND id = ?');
  const upsertStmt = db.prepare(`
    INSERT INTO auth_kv (category, id, iv, ciphertext, tag, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(category, id) DO UPDATE SET
      iv = excluded.iv,
      ciphertext = excluded.ciphertext,
      tag = excluded.tag,
      updated_at = excluded.updated_at
  `);
  const deleteStmt = db.prepare('DELETE FROM auth_kv WHERE category = ? AND id = ?');
  const listStmt = db.prepare('SELECT category, id FROM auth_kv');

  const read = (category, id) => {
    const row = selectStmt.get(category, id);
    if (!row) return null;
    try {
      return decryptJson(row, encryptionKey);
    } catch (err) {
      logger.error('Failed to decrypt auth record', { category, code: err.code || err.message });
      const error = new Error('Unable to decrypt session data');
      error.code = 'AUTH_DECRYPT_FAILED';
      throw error;
    }
  };

  const write = (category, id, value) => {
    const packed = encryptJson(value, encryptionKey);
    upsertStmt.run(category, id, packed.iv, packed.ciphertext, packed.tag, nowIso());
  };

  const remove = (category, id) => {
    deleteStmt.run(category, id);
  };

  const creds = read('creds', 'default') || initCreds;

  const state = {
    creds,
    keys: {
      get: async (type, ids) => {
        const data = {};
        for (const id of ids) {
          data[id] = read(type, id);
        }
        return data;
      },
      set: async (data) => {
        db.exec('BEGIN');
        try {
          for (const category of Object.keys(data || {})) {
            for (const id of Object.keys(data[category] || {})) {
              const value = data[category][id];
              if (value) write(category, id, value);
              else remove(category, id);
            }
          }
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      }
    }
  };

  const saveCreds = async () => {
    write('creds', 'default', state.creds);
  };

  if (!read('creds', 'default')) {
    write('creds', 'default', creds);
  }

  return {
    state,
    saveCreds,
    close() {
      try { db.close(); } catch { /* already closed */ }
    },
    integrityCheck() {
      const row = db.prepare('PRAGMA integrity_check').get();
      return row?.integrity_check || row?.['integrity_check'] || 'unknown';
    },
    checkpoint() {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    },
    listKeys() {
      return listStmt.all().map((row) => `${row.category}:${row.id}`);
    }
  };
}

export async function openEncryptedAuth({ dbPath, encryptionKey }) {
  const initCreds = await defaultInitCreds();
  return createSqliteAuthState({ dbPath, encryptionKey, initCreds });
}

export function serializeAuthJson(value) {
  return JSON.stringify(value, bufferReplacer);
}

export function parseAuthJson(text) {
  return JSON.parse(text, bufferReviver);
}
