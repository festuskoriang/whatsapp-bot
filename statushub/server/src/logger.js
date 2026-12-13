const SENSITIVE = /qr|pairing.?code|pairingCode|cred|private.?key|noiseKey|signedIdentity|sessionKey|ciphertext|authState|preKey/i;

function redact(value, key = '') {
  if (SENSITIVE.test(key)) return '[redacted]';
  if (typeof value === 'string') {
    if (value.length > 400 && /A[A-Za-z0-9+/=]{40,}/.test(value)) return '[redacted]';
    return value;
  }
  if (Buffer.isBuffer(value)) return '[bytes]';
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redact(v, k);
    return out;
  }
  return value;
}

export function createLogger(scope = 'statushub') {
  const write = (level, message, extra) => {
    const line = {
      ts: new Date().toISOString(),
      level,
      scope,
      message,
      ...(extra ? { extra: redact(extra) } : {})
    };
    const payload = JSON.stringify(line);
    if (level === 'error') console.error(payload);
    else if (level === 'warn') console.warn(payload);
    else console.log(payload);
  };
  return {
    debug: (message, extra) => write('debug', message, extra),
    info: (message, extra) => write('info', message, extra),
    warn: (message, extra) => write('warn', message, extra),
    error: (message, extra) => write('error', message, extra),
    child(nextScope) {
      return createLogger(`${scope}:${nextScope}`);
    }
  };
}

export const logger = createLogger();
