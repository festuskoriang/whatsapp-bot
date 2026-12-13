import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSessionKey, encryptJson, decryptJson, wrapSessionKey, unwrapSessionKey, deriveMasterKey } from '../src/whatsapp/crypto.js';

test('AES-256-GCM encrypts and decrypts JSON including buffers', () => {
  const key = generateSessionKey();
  const payload = { hello: 'world', buf: Buffer.from('secret-bytes') };
  const packed = encryptJson(payload, key);
  const out = decryptJson(packed, key);
  assert.equal(out.hello, 'world');
  assert.ok(Buffer.isBuffer(out.buf));
  assert.equal(out.buf.toString(), 'secret-bytes');
});

test('wrong key fails closed', () => {
  const packed = encryptJson({ a: 1 }, generateSessionKey());
  assert.throws(() => decryptJson(packed, generateSessionKey()));
});

test('session keys are wrapped with the master key, not stored as plaintext', () => {
  const master = deriveMasterKey('unit-test-master');
  const sessionKey = generateSessionKey();
  const wrapped = wrapSessionKey(sessionKey, master);
  assert.equal(wrapped.ciphertext.includes(sessionKey.toString('base64')), false);
  const unwrapped = unwrapSessionKey(wrapped, master);
  assert.deepEqual(unwrapped, sessionKey);
});
