import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export function deriveMasterKey(secret) {
  return createHash('sha256').update(String(secret), 'utf8').digest();
}

export function generateSessionKey() {
  return randomBytes(32);
}

export function encryptBuffer(plain, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte key');
  }
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGO, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv, ciphertext, tag };
}

export function decryptBuffer({ iv, ciphertext, tag }, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('AES-256-GCM requires a 32-byte key');
  }
  const decipher = createDecipheriv(ALGO, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encryptJson(value, key) {
  const plain = Buffer.from(JSON.stringify(value, bufferReplacer), 'utf8');
  const packed = encryptBuffer(plain, key);
  return {
    iv: packed.iv.toString('base64'),
    ciphertext: packed.ciphertext.toString('base64'),
    tag: packed.tag.toString('base64')
  };
}

export function decryptJson(payload, key) {
  const plain = decryptBuffer({
    iv: Buffer.from(payload.iv, 'base64'),
    ciphertext: Buffer.from(payload.ciphertext, 'base64'),
    tag: Buffer.from(payload.tag, 'base64')
  }, key);
  return JSON.parse(plain.toString('utf8'), bufferReviver);
}

export function wrapSessionKey(sessionKey, masterKey) {
  return encryptJson({ k: sessionKey.toString('base64') }, masterKey);
}

export function unwrapSessionKey(payload, masterKey) {
  const parsed = decryptJson(payload, masterKey);
  return Buffer.from(parsed.k, 'base64');
}

export function bufferReplacer(_key, value) {
  if (value?.type === 'Buffer' && Array.isArray(value.data)) return value;
  if (Buffer.isBuffer(value)) return { type: 'Buffer', data: [...value] };
  if (value instanceof Uint8Array) return { type: 'Buffer', data: [...value] };
  return value;
}

export function bufferReviver(_key, value) {
  if (value && value.type === 'Buffer' && Array.isArray(value.data)) {
    return Buffer.from(value.data);
  }
  return value;
}

export function secureCompare(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('hex');
}
