import path from 'node:path';
import { randomUUID } from 'node:crypto';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function newId() {
  return randomUUID();
}

export function assertUuid(value, field = 'id') {
  if (!UUID_RE.test(String(value || ''))) {
    const err = new Error(`Invalid ${field}`);
    err.status = 400;
    err.code = 'INVALID_ID';
    throw err;
  }
  return String(value);
}

export function resolveTenantPath(root, userId, sessionId) {
  const safeUser = assertUuid(userId, 'userId');
  const safeSession = assertUuid(sessionId, 'sessionId');
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, safeUser, safeSession);
  const relative = path.relative(resolvedRoot, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    const err = new Error('Invalid session path');
    err.status = 400;
    err.code = 'PATH_ESCAPE';
    throw err;
  }
  return target;
}
