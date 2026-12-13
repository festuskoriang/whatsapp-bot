import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateSessionKey } from '../src/whatsapp/crypto.js';
import { createSqliteAuthState } from '../src/whatsapp/sqliteAuth.js';
import { migrateMultiFileAuth } from '../src/whatsapp/migrateAuth.js';

test('SQLite auth persists creds and keys', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
  const dbPath = path.join(dir, 'auth.sqlite');
  const key = generateSessionKey();
  const auth = createSqliteAuthState({ dbPath, encryptionKey: key, initCreds: { me: { id: '1' } } });
  auth.state.creds.registrationId = 42;
  await auth.saveCreds();
  await auth.state.keys.set({ 'pre-key': { '1': { key: Buffer.from('abc') } } });
  auth.close();

  const again = createSqliteAuthState({ dbPath, encryptionKey: key, initCreds: { me: null } });
  assert.equal(again.state.creds.registrationId, 42);
  const keys = await again.state.keys.get('pre-key', ['1']);
  assert.equal(Buffer.from(keys['1'].key).toString(), 'abc');
  again.close();
});

test('encryption key is required and not written into the sqlite file as plaintext json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
  const dbPath = path.join(dir, 'auth.sqlite');
  const key = generateSessionKey();
  const auth = createSqliteAuthState({ dbPath, encryptionKey: key, initCreds: { noiseKey: 'top-secret-material' } });
  auth.close();
  const raw = fs.readFileSync(dbPath);
  assert.equal(raw.includes(Buffer.from('top-secret-material')), false);
});

test('corrupt sqlite files fail integrity check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
  const dbPath = path.join(dir, 'auth.sqlite');
  fs.writeFileSync(dbPath, 'this is not a database');
  assert.throws(
    () => createSqliteAuthState({ dbPath, encryptionKey: generateSessionKey(), initCreds: {} }),
    (err) => err.code === 'ERR_SQLITE_ERROR' || err.code === 'DB_CORRUPT' || /not a database|malformed|SQLITE/i.test(String(err.message))
  );
});

test('migrates multi-file auth folders into sqlite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
  const folder = path.join(dir, 'legacy');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'creds.json'), JSON.stringify({ me: { id: '254711111111:1@s.whatsapp.net' } }));
  fs.writeFileSync(path.join(folder, 'pre-key-9.json'), JSON.stringify({ n: 9 }));
  const auth = createSqliteAuthState({
    dbPath: path.join(dir, 'auth.sqlite'),
    encryptionKey: generateSessionKey(),
    initCreds: {}
  });
  const result = await migrateMultiFileAuth(folder, auth);
  assert.equal(result.migrated >= 2, true);
  assert.equal(auth.state.creds.me.id.startsWith('254711111111'), true);
  const keys = await auth.state.keys.get('pre-key', ['9']);
  assert.equal(keys['9'].n, 9);
  auth.close();
});
